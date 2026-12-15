import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { APICallError } from "ai";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { Infer } from "convex/values";
import { api, internal } from "../convex/_generated/api.js";
import type { Id } from "../convex/_generated/dataModel.js";
import { shell, workspace } from "../host/sandbox.ts";
import { loadImages } from "../host/media.ts";
import { swarmTools } from "../host/tools.ts";
import { conversation } from "../host/conversation.ts";
import { Transcript } from "../host/transcript.ts";
import { describeFailure, recordPart } from "../host/model-stream.ts";
import { ClaudeStream } from "../host/providers/claude-stream.ts";
import { UsageLimit } from "../host/providers/limits.ts";
import { retryBackoff, transientFailure } from "../host/providers/retry.ts";
import { chunkSize, windowSize } from "../shared/transcript.ts";
import type { inventory } from "../shared/settings.ts";
import { limits } from "../shared/swarm.ts";
import { extractMentions, postProblem } from "../shared/social.ts";
import { deployment } from "./deployment.ts";

const runtime = await deployment();

const { client, root } = runtime;

const competitor = new ConvexHttpClient(runtime.url);

const { token, host } = runtime.authorize();

const model = "Local/qwen3";

const source = {
  entries: [
    {
      kind: "model",
      provider: "Local",
      model: "qwen3",
      baseURL: "http://127.0.0.1:11434/v1",
    },
    { kind: "skill", name: "review", instructions: "Review the changes." },
    { kind: "mcp", name: "docs", url: "https://example.org/mcp" },
  ],
  bindings: [],
} satisfies Infer<typeof inventory>;

const configure = (input: Infer<typeof inventory>) =>
  client.mutation(api.settings.configure, {
    token: host,
    root,
    source: input,
  });

const catalog = async () =>
  (await client.query(api.projects.list, { token })).catalog;

beforeAll(async () => {
  await client.mutation(api.settings.configure, { token: host, root, source });
});

test("global overrides survive host registration and apply to the next turn without breaking bot references", async () => {
  const { scope, lead } = await project("Configuration");

  const skill = {
    kind: "skill" as const,
    name: "offline",
    instructions: "Check the cache",
  };

  await client.mutation(api.settings.change, {
    token,
    change: { action: "save", original: null, entry: skill },
  });

  await client.mutation(api.projects.save, {
    ...scope,
    agentId: lead._id,
    profile: { ...lead.profile, skills: [skill.name] },
  });

  await expect(
    client.mutation(api.settings.change, {
      token,
      change: { action: "remove", entry: skill },
    }),
  ).rejects.toThrow("Atlas");

  await expect(
    client.mutation(api.settings.change, {
      token,
      change: {
        action: "save",
        original: null,
        entry: {
          kind: "mcp",
          name: "private",
          url: "http://example.org/insecure",
        },
      },
    }),
  ).rejects.toThrow("HTTPS");

  const entry = { ...skill, instructions: "Inspect the local database first." };

  await client.mutation(api.settings.change, {
    token,
    change: { action: "save", original: skill, entry },
  });

  await client.mutation(api.settings.configure, { token: host, root, source });

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { job } = await take(lead._id);

  expect(job.resources.filter((item) => item.kind === "skill")).toEqual([
    entry,
  ]);

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

afterAll(() => runtime.stop());

function profile(name: string, persona = "Analyze regressions") {
  return {
    name,
    persona,
    model,
    integrations: ["docs"],
    enabled: true,
  };
}

async function project(name: string) {
  const projectId = await client.mutation(api.projects.create, {
    token,
    name,
    directory: crypto.randomUUID(),
    goal: "Improve build performance",
    orchestrator: profile("Atlas"),
  });

  const scope = { token, projectId };

  const agents = await client.query(api.projects.members, scope);

  const lead = agents.find((bot) => bot.lead);

  if (!lead) throw new Error("Orchestrator missing");

  expect(agents.filter((bot) => bot.lead)).toHaveLength(1);

  return { scope, lead };
}

async function take(agentId: Id<"agents">, chat = false) {
  const actor = { agentId, key: crypto.randomUUID() };

  const job = await client.mutation(api.runner.acquire, {
    token: host,
    actor,
    chat,
  });

  if (!job) throw new Error("No work queued");

  return { actor, job };
}

test("provider backoff recovers transient failures but respects quota, replay safety and cancellation", async () => {
  const request = {
    url: "https://example.org/responses",
    requestBodyValues: {},
    message: "Provider overloaded",
    statusCode: 503,
  };

  const overloaded = new APICallError(request);

  for (const failure of [
    overloaded,
    { status: 529 },
    { statusCode: 502 },
    { code: "ECONNRESET" },
  ])
    expect(transientFailure(failure).retryable).toBe(true);

  expect(
    transientFailure(
      new APICallError({
        ...request,
        responseHeaders: { "Retry-After": "2" },
      }),
    ),
  ).toMatchObject({ retryable: true, retryAfterMs: 2000 });

  for (const failure of [
    new APICallError({ ...request, statusCode: 400 }),
    new UsageLimit(0),
    new APICallError({
      ...request,
      statusCode: 429,
      data: {
        response: {
          error: { code: "subscription_sharing_usage_limit_exceeded" },
        },
      },
    }),
    new ConvexError("Provider overloaded"),
    new DOMException("Provider overloaded", "AbortError"),
  ])
    expect(transientFailure(failure).retryable).toBe(false);

  const controller = new AbortController();
  const options = { signal: controller.signal, baseMs: 5, maxMs: 20 };

  const recover = (attempt: number) =>
    attempt <= 2 ? Promise.reject(overloaded) : Promise.resolve("response");

  expect(await retryBackoff(recover, options)).toBe("response");

  let attempts = 0;

  const unavailable = () => {
    attempts++;

    return Promise.reject(overloaded);
  };

  await expect(
    retryBackoff(unavailable, { ...options, canRetry: () => false }),
  ).rejects.toBe(overloaded);

  expect(attempts).toBe(1);

  attempts = 0;

  await expect(
    retryBackoff(unavailable, {
      ...options,
      onRetry: () => controller.abort(),
    }),
  ).rejects.toMatchObject({ name: "AbortError" });

  expect(attempts).toBe(1);

  await expect(retryBackoff(unavailable, options)).rejects.toMatchObject({
    name: "AbortError",
  });

  expect(attempts).toBe(1);
});

test("provider web searches persist queries, sources and failures without Claude's encrypted content", async () => {
  const { scope, lead } = await project("Provider searches");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(lead._id);

  const stream = new Transcript(client, actor);

  const search = {
    toolName: "web_search",
    toolCallId: "openai",
    providerExecuted: true,
    input: {},
  };

  const failed = { ...search, toolCallId: "unavailable" };

  recordPart(stream, { ...search, type: "tool-call" });

  recordPart(stream, { ...failed, type: "tool-call" });

  recordPart(stream, {
    ...search,
    type: "tool-result",
    output: {
      action: { type: "search", query: "browser cache controls" },
      sources: [{ type: "url", url: "https://example.org/cache" }],
    },
  });

  recordPart(stream, {
    ...failed,
    type: "tool-error",
    error: new Error("Search unavailable"),
  });

  const claude = new ClaudeStream(stream);

  claude.observe({
    type: "assistant",
    uuid: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    parent_tool_use_id: null,
    message: {
      type: "message",
      id: "msg_search",
      model: "claude-sonnet-4-6",
      role: "assistant",
      container: null,
      context_management: null,
      diagnostics: null,
      stop_details: null,
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: {
        input_tokens: 12,
        output_tokens: 20,
        cache_creation: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
        fallback_credit: null,
        inference_geo: null,
        iterations: null,
        output_tokens_details: null,
        service_tier: null,
        speed: null,
        server_tool_use: { web_fetch_requests: 0, web_search_requests: 1 },
      },
      content: [
        {
          type: "server_tool_use",
          id: "srv_search",
          name: "web_search",
          input: { query: "service worker lifecycle" },
        },
        {
          type: "web_search_tool_result",
          tool_use_id: "srv_search",
          content: [
            {
              type: "web_search_result",
              title: "Worker lifecycle",
              url: "https://example.org/workers",
              encrypted_content: "opaque-provider-payload",
              page_age: null,
            },
          ],
        },
      ],
    },
  });

  await stream.flush();

  const rows = await competitor.query(api.transcript.read, {
    ...scope,
    agentId: lead._id,
  });

  const searches = rows.filter(
    (row) => row.kind === "tool" && row.name === "web_search",
  );

  const openai = searches.find((row) =>
    row.input?.includes("browser cache controls"),
  );

  const native = searches.find((row) =>
    row.input?.includes("service worker lifecycle"),
  );

  expect(openai?.state).toBe("done");
  expect(openai?.body).toContain("https://example.org/cache");

  expect(searches.find((row) => row.state === "failed")?.body).toContain(
    "Search unavailable",
  );

  expect(native?.state).toBe("done");
  expect(native?.body).toContain("Worker lifecycle");
  expect(native?.body).toContain("https://example.org/workers");
  expect(JSON.stringify(rows)).not.toContain("opaque-provider-payload");
  expect(JSON.stringify(rows)).not.toContain("encrypted_content");

  await clearProject(scope, "delete");
});

test("live messages survive reload, revisions, long tool output and cancellation without crossing bot boundaries", async () => {
  const { scope, lead } = await project("Transcript");

  const other = await project("Other stream");

  const worker = await client.mutation(api.projects.save, {
    ...scope,
    profile: profile("Piper"),
  });

  const address = { ...scope, agentId: lead._id };

  const message = {
    ...scope,
    body: "Check the rebuild",
    requestId: crypto.randomUUID(),
  };

  await client.mutation(api.chat.send, message);

  await client.mutation(api.chat.send, message);

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(lead._id);

  const live = new Transcript(client, actor);
  const received = Promise.withResolvers<string>();

  const stop = client.onUpdate(
    api.transcript.read,
    address,
    (rows) => {
      const draft = rows.find(
        (row) => row.kind === "assistant" && row.state === "running",
      );

      if (draft) received.resolve(draft.body);
    },
    received.reject,
  );

  recordPart(live, { type: "text-delta", id: "plan", text: "Inspecting" });

  expect(await received.promise).toBe("Inspecting");

  stop();

  expect((await competitor.query(api.transcript.head, address)).status).toBe(
    "Writing",
  );

  recordPart(live, { type: "text-delta", id: "plan", text: " the graph." });

  recordPart(live, { type: "text-end", id: "plan" });

  live.call("logs", "shell", { command: "cat build.log" });

  live.call("docs", "manuals_search", { query: "caching" });

  live.result("docs", "Missing index", true);

  const output = `${"x".repeat(chunkSize - 1)}𐐀 build stopped`;

  const directory = await workspace(root, "tool-output");

  await writeFile(join(directory, "build.log"), output);

  const result = await shell(
    directory,
    "cat build.log; exit 1",
    new AbortController().signal,
    (chunk) => live.output("logs", chunk),
  );

  live.shellExit("logs", result.code);

  live.result("logs", result);

  live.note("context", `Turn authorization: ${actor.key}`);

  await live.flush();

  const stored = await competitor.query(api.transcript.read, address);

  expect(
    stored.filter((row) => row.kind === "operator").map((row) => row.body),
  ).toEqual([message.body]);

  expect(
    stored.filter((row) => row.kind === "assistant").map((row) => row.body),
  ).toEqual(["Inspecting the graph."]);

  expect(
    stored
      .filter((row) => row.name === "shell")
      .map((row) => row.body)
      .join(""),
  ).toBe(output);

  expect(stored.find((row) => row.name === "manuals_search")).toMatchObject({
    state: "failed",
    body: "Missing index",
  });

  expect(stored.at(-1)?.body).not.toContain(actor.key);

  const errors = await client.query(api.transcript.find, {
    ...address,
    term: "",
    kind: "error",
    cursor: null,
  });

  expect(errors.results).toHaveLength(2);
  expect(errors.results[0]?.excerpt).toContain("build stopped");
  expect(errors.results[1]?.excerpt).toContain("Missing index");

  const matchingFailure = await client.query(api.transcript.find, {
    ...address,
    term: "stopped",
    kind: "error",
    cursor: null,
  });

  expect(matchingFailure.results.map((row) => row.kind)).toEqual(["tool"]);

  const search = { ...address, term: "caching", cursor: null };

  expect(
    (await client.query(api.transcript.find, search)).results[0]?.excerpt,
  ).toContain("Missing index");

  expect(
    (await client.query(api.transcript.find, { ...search, agentId: worker }))
      .results,
  ).toEqual([]);

  await expect(
    client.query(api.transcript.read, { ...other.scope, agentId: lead._id }),
  ).rejects.toThrow("not found");

  await expect(
    client.query(api.transcript.find, { ...search, token: host }),
  ).rejects.toThrow("reconnect");

  const update = {
    kind: "assistant",
    key: "draft",
    revision: 2,
    body: "Current",
    state: "running",
  } as const;

  await client.mutation(api.transcript.publish, { actor, update });

  await client.mutation(api.transcript.publish, {
    actor,
    update: { ...update, revision: 1, body: "Stale" },
  });

  await client.mutation(api.projects.setRunning, { ...scope, running: false });

  await expect(
    client.mutation(api.transcript.publish, { actor, update }),
  ).rejects.toThrow("cancelled");

  const stopped = await competitor.query(api.transcript.read, address);

  expect(stopped.find((row) => row.key === "draft")).toMatchObject({
    body: "Current",
    state: "cancelled",
  });

  expect(stopped.at(-1)?.state).toBe("cancelled");
});

test("search finds old messages across pages and a history window stays put when more arrive", async () => {
  const { lead, scope } = await project("Search");

  const address = { ...scope, agentId: lead._id };

  const send = (body: string) =>
    client.mutation(api.chat.send, {
      ...scope,
      body,
      requestId: crypto.randomUUID(),
    });

  await send("Locate the original checkpoint");

  await Promise.all(
    Array.from({ length: windowSize }, (_, index) =>
      send(`Checkpoint ${index + 1}`),
    ),
  );

  const live = await client.query(api.transcript.read, address);

  expect(live.some((row) => row.body.includes("original"))).toBe(false);

  const query = { ...address, term: "checkpoint", cursor: null };

  const first = await client.query(api.transcript.find, query);

  if (!first.next) throw new Error("Missing search continuation");

  const rest = await client.query(api.transcript.find, {
    ...query,
    cursor: first.next,
  });

  const hits = [...first.results, ...rest.results].map((row) => row.number);

  expect(new Set(hits).size).toBe(windowSize + 1);

  const match = await client.query(api.transcript.find, {
    ...query,
    term: "original",
  });

  const through = match.results[0]?.number;

  if (!through) throw new Error("Missing search result");

  await send("New arrival");

  expect(
    (await client.query(api.transcript.read, { ...address, through })).at(-1)
      ?.body,
  ).toBe("Locate the original checkpoint");

  expect((await client.query(api.transcript.read, address)).at(-1)?.body).toBe(
    "New arrival",
  );
});

test("agents load enabled skills on demand, with separate all, selected and none policies", async () => {
  const { scope, lead } = await project("Library");

  const task = "Trace the slow build";

  const skill = {
    kind: "skill" as const,
    name: "tracing",
    description: "Find slow steps",
    instructions: "Measure one stage at a time.",
  };

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  const leadTools = swarmTools(
    client,
    kickoff.job,
    kickoff.actor,
    root,
    new AbortController().signal,
  ).tools;

  const call = { toolCallId: "pick", messages: [], context: {} };

  expect(leadTools.load_skill?.execute({ name: "review" }, call)).toBe(
    "Review the changes.",
  );

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [
      profile("Reed", "Trace build pipelines"),
      { ...profile("Fern", "Build diagnostics"), skills: ["review"] },
      { ...profile("Ash", "Build performance"), skills: [] },
    ],
    tasks: [task],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  await client.mutation(api.settings.change, {
    token,
    change: { action: "save", original: null, entry: skill },
  });

  const members = await client.query(api.projects.members, scope);

  async function start(name: string) {
    const bot = members.find((item) => item.profile.name === name);

    if (!bot) throw new Error(`Missing ${name}`);

    const { job, actor } = await take(bot._id);

    const { tools } = swarmTools(
      client,
      job,
      actor,
      root,
      new AbortController().signal,
    );

    return { bot, job, tools };
  }

  const all = await start("Reed");

  const selected = await start("Fern");

  const none = await start("Ash");

  expect(all.tools.load_skill?.execute({ name: skill.name }, call)).toBe(
    skill.instructions,
  );

  expect(selected.tools.load_skill?.execute({ name: "review" }, call)).toBe(
    "Review the changes.",
  );

  expect(() =>
    selected.tools.load_skill?.execute({ name: skill.name }, call),
  ).toThrow("not enabled");

  expect(none.job.resources.some((item) => item.kind === "skill")).toBe(false);
  expect(none.tools.load_skill).toBeUndefined();

  await client.mutation(api.projects.save, {
    ...scope,
    agentId: none.bot._id,
    profile: { ...none.bot.profile, skills: null },
  });

  const restored = await start("Ash");

  expect(restored.tools.load_skill?.execute({ name: skill.name }, call)).toBe(
    skill.instructions,
  );

  await client.mutation(api.projects.setRunning, { ...scope, running: false });

  await client.mutation(api.settings.change, {
    token,
    change: { action: "remove", entry: skill },
  });
});

test("the project boundary protects membership, configuration and private messages", async () => {
  const { scope, lead } = await project("Quartz");

  const other = await project("Tide");

  const save = (name: string, overrides = {}) =>
    client.mutation(api.projects.save, {
      ...scope,
      profile: { ...profile(name), ...overrides },
    });

  await expect(
    client.query(api.projects.list, { token: host }),
  ).rejects.toThrow("reconnect");

  await expect(save("ATLAS")).rejects.toThrow("already belongs");

  await expect(save("Jet", { model: "unlisted" })).rejects.toThrow("settings");

  await expect(save("Jet", { skills: ["unlisted"] })).rejects.toThrow(
    "settings",
  );

  await expect(save("Jet", { integrations: ["unlisted"] })).rejects.toThrow(
    "settings",
  );

  await expect(
    client.mutation(api.projects.save, {
      ...scope,
      agentId: other.lead._id,
      profile: profile("Foreign"),
    }),
  ).rejects.toThrow("not found");

  await expect(
    client.query(api.feed.view, { ...scope, agentId: other.lead._id }),
  ).rejects.toThrow("not found");

  const worker = await save("Jet");

  const message = {
    ...scope,
    body: "Private design question",
    requestId: crypto.randomUUID(),
  };

  const id = await client.mutation(api.chat.send, message);

  expect(await client.mutation(api.chat.send, message)).toBe(id);

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const first = await take(lead._id);

  expect(first.job.mode).toBe("kickoff");
  expect(first.job.chat).toEqual([]);

  await expect(take(worker)).rejects.toThrow("No work queued");

  await client.mutation(api.orchestrator.launch, {
    actor: first.actor,
    bots: [],
    tasks: ["Check build output"],
  });

  await client.mutation(api.runner.finish, { actor: first.actor });

  const chat = await take(lead._id, true);

  expect(chat.job.mode).toBe("chat");
  expect(chat.job.chat[0]?.body).toBe(message.body);

  await expect(
    client.mutation(api.orchestrator.manage, {
      actor: chat.actor,
      agentId: worker,
      profile: profile("Changed"),
    }),
  ).rejects.toThrow("cancelled");

  await client.mutation(api.chat.deliver, {
    actor: chat.actor,
    body: "Private response",
    requestId: crypto.randomUUID(),
    final: true,
  });

  await client.mutation(api.runner.finish, { actor: chat.actor });

  const next = await take(worker);

  expect(next.job.chat).toEqual([]);
  expect(next.job.swarm).toEqual([]);

  await expect(
    client.mutation(api.orchestrator.manage, {
      actor: next.actor,
      profile: profile("Extra"),
    }),
  ).rejects.toThrow("orchestrator");

  expect(
    (await client.query(api.chat.history, scope)).map((row) => row.body),
  ).toEqual(["Private response", message.body]);

  expect(await client.query(api.chat.history, other.scope)).toEqual([]);

  expect(
    (await client.query(api.feed.view, scope)).map((row) => row.body),
  ).toEqual(["Check build output"]);

  const foreignPost = await client.mutation(api.feed.submit, {
    actor: other.scope,
    task: true,
    body: "Another project",
    requestId: crypto.randomUUID(),
  });

  await expect(
    client.mutation(api.feed.respond, {
      actor: next.actor,
      postId: foreignPost,
      body: "Reply",
      requestId: crypto.randomUUID(),
      action: "reply",
    }),
  ).rejects.toThrow("not found");

  await client.mutation(api.projects.setRunning, { ...scope, running: false });

  await expect(
    client.mutation(api.feed.doomscroll, { actor: next.actor }),
  ).rejects.toThrow("cancelled");
});

test("spend follows each bot across work, chat, errors and retries until reset", async () => {
  const { scope, lead } = await project("Metering");

  const members = () => client.query(api.projects.members, scope);
  const usage = { costUsd: 0.125, inputTokens: 40, outputTokens: 12 };

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [profile("Quinn")],
    tasks: ["Measure latency"],
  });

  await client.mutation(api.chat.send, {
    ...scope,
    body: "What's running?",
    requestId: "question",
  });

  const chat = await take(lead._id, true);

  await client.mutation(api.chat.deliver, {
    actor: chat.actor,
    body: "We're measuring latency.",
    final: true,
    requestId: "answer",
  });

  const reply = { actor: chat.actor, usage };

  await client.mutation(api.runner.finish, reply);

  await client.mutation(api.runner.finish, reply);

  await client.mutation(api.runner.finish, { actor: kickoff.actor, usage });

  const worker = (await members()).find((bot) => !bot.lead);

  if (!worker) throw new Error("Missing worker");

  const first = await take(worker._id);

  const [post] = await client.mutation(api.feed.doomscroll, {
    actor: first.actor,
  });

  if (!post) throw new Error("Missing work");

  await client.mutation(api.feed.respond, {
    actor: first.actor,
    postId: post._id,
    action: "claim",
    body: "Measuring latency",
    requestId: "start",
  });

  await client.mutation(api.runner.finish, { actor: first.actor, usage });

  const second = await take(worker._id);

  const failed = {
    actor: second.actor,
    error: "Provider disconnected",
    usage: { costUsd: 0.5, inputTokens: 100, outputTokens: 1 },
  };

  await client.mutation(api.runner.finish, failed);

  await client.mutation(api.runner.finish, failed);

  const totals = await members();

  expect(totals.find((bot) => bot.lead)?.spend).toEqual({
    costUsd: 0.25,
    inputTokens: 80,
    outputTokens: 24,
    turns: 2,
  });

  expect(totals.find((bot) => bot._id === worker._id)?.spend).toEqual({
    costUsd: 0.625,
    inputTokens: 140,
    outputTokens: 13,
    turns: 2,
  });

  await client.mutation(api.cleanup.request, {
    ...scope,
    action: "reset",
    requestId: "reset-spend",
  });

  expect((await members()).map((bot) => bot.spend)).toEqual([
    undefined,
    undefined,
  ]);
});

describe("operator timeline", () => {
  const body = "Scanning for available tasks";
  let timeline: Awaited<ReturnType<typeof project>>;
  let personalized: Awaited<ReturnType<typeof project>>;

  beforeAll(async () => {
    timeline = await project("Timeline");

    personalized = await project("For You");

    const temp = dirname(root);
    const fixture = join(temp, "legacy-posts.json");

    await writeFile(
      fixture,
      JSON.stringify(
        [timeline, personalized].map(({ scope, lead }) => ({
          projectId: scope.projectId,
          author: lead._id,
          body,
          state: "update",
          requestId: "legacy",
          activity: Date.now(),
          replies: 0,
          seenBy: [],
        })),
      ),
    );

    await promisify(execFile)(
      resolve("node_modules/.bin/convex"),
      ["import", "--append", "--table", "posts", fixture],
      {
        cwd: join(temp, "app"),
        env: {
          HOME: process.env["HOME"],
          PATH: process.env["PATH"],
          CONVEX_AGENT_MODE: "anonymous",
        },
      },
    );
  });

  test("caps pages and skips legacy agent chatter without losing the cursor", async () => {
    const { scope, lead } = timeline;

    const page = (cursor: string | null, numItems: number) =>
      client.query(api.timeline.list, {
        ...scope,
        paginationOpts: { cursor, numItems },
      });

    expect((await client.query(api.feed.view, scope))[0]?.author).toBe(
      lead._id,
    );

    expect((await page(null, 1)).page).toEqual([]);

    const ids = await Promise.all(
      Array.from({ length: limits.page + 1 }, (_, index) =>
        client.mutation(api.feed.submit, {
          actor: scope,
          body: index ? `Update ${index}` : body,
          requestId: `timeline-${index}`,
        }),
      ),
    );

    const first = await page(null, limits.page * 2);

    expect(first.page).toHaveLength(limits.page);
    expect(first.isDone).toBe(false);

    const second = await page(first.continueCursor, limits.page);

    expect(second.isDone).toBe(true);

    const posts = [...first.page, ...second.page];

    expect(posts.map((post) => post._id).toSorted()).toEqual(ids.toSorted());

    const times = posts.map((post) => post._creationTime);

    expect(times).toEqual(times.toSorted((a, b) => b - a));

    expect((await page(null, 0)).page).toHaveLength(1);
  });

  test("For You surfaces decisions, engaged builds and new operator posts without backstage chatter", async () => {
    const { scope, lead } = personalized;

    await client.mutation(api.projects.setRunning, { ...scope, running: true });

    const kickoff = await take(lead._id);

    await client.mutation(api.orchestrator.launch, {
      actor: kickoff.actor,
      bots: [profile("Juno")],
      tasks: ["Review the export"],
    });

    await client.mutation(api.runner.finish, { actor: kickoff.actor });

    const worker = (await client.query(api.projects.members, scope)).find(
      (bot) => !bot.lead,
    );

    if (!worker) throw new Error("Missing worker");

    const { actor } = await take(worker._id);

    const question = await client.mutation(api.feed.submit, {
      actor,
      body: "@operator the export is blocked. can you confirm the file format?",
      requestId: "decision",
    });

    const build = await client.mutation(api.feed.submit, {
      actor,
      body: "the new index skips unchanged files",
      diagram: ["Changed files", "Index"],
      requestId: "build",
    });

    await client.mutation(api.timeline.react, {
      actor: scope,
      postId: build,
      emoji: "🔥",
      reacted: true,
    });

    await client.mutation(api.feed.like, {
      actor: scope,
      postId: build,
      liked: true,
    });

    const routine = await client.mutation(api.feed.submit, {
      actor,
      body: "local tests passed",
      requestId: "routine",
    });

    await Promise.all(
      Array.from({ length: limits.page }, (_, index) =>
        client.mutation(api.feed.submit, {
          actor,
          body: `checked export format ${index}`,
          requestId: `routine-${index}`,
        }),
      ),
    );

    const ranked = await client.query(api.timeline.forYou, scope);

    const ids = ranked.map((post) => post._id);

    expect(ids).toContain(question);
    expect(ids).toContain(build);
    expect(ids).not.toContain(routine);
    expect(ranked.map((post) => post.body)).not.toContain(body);

    const times = ranked.map((post) => post._creationTime);

    expect(times).toEqual(times.toSorted((a, b) => b - a));

    await client.mutation(api.feed.respond, {
      actor: scope,
      postId: question,
      action: "reply",
      body: "CSV please",
      requestId: "answer",
    });

    const own = await client.mutation(api.feed.submit, {
      actor: scope,
      body: "add a header row too",
      requestId: "follow-up",
    });

    expect((await client.query(api.timeline.forYou, scope))[0]?._id).toBe(own);

    await client.mutation(api.runner.finish, { actor });

    await client.mutation(api.projects.setRunning, {
      ...scope,
      running: false,
    });
  });

  test("For You keeps an older operator update when bot questions fill the page", async () => {
    const { scope, lead } = await project("Busy feed");

    const own = await client.mutation(api.feed.submit, {
      actor: scope,
      task: false,
      body: "Use the new build",
      requestId: "operator",
    });

    await client.mutation(api.projects.setRunning, { ...scope, running: true });

    const { actor } = await take(lead._id);

    await client.mutation(api.orchestrator.launch, {
      actor,
      bots: [profile("Kit")],
      tasks: ["Review the deployment"],
    });

    await Promise.all(
      Array.from({ length: limits.page + 1 }, (_, index) =>
        client.mutation(api.feed.submit, {
          actor,
          body: `@operator should we deploy build ${index}?`,
          requestId: `build-${index}`,
        }),
      ),
    );

    const latest = await client.query(api.feed.view, scope);

    expect(latest.map((post) => post._id)).not.toContain(own);

    const ranked = await client.query(api.timeline.forYou, scope);

    expect(ranked.map((post) => post._id)).toContain(own);

    await client.mutation(api.runner.finish, { actor });

    await client.mutation(api.projects.setRunning, {
      ...scope,
      running: false,
    });
  });
});

async function deploymentRequest(
  endpoint: "mutation" | "run_test_function",
  payload: object,
) {
  const config: unknown = JSON.parse(
    await readFile(
      join(dirname(root), "app", ".convex/local/default/config.json"),
      "utf8",
    ),
  );

  if (
    !config ||
    typeof config !== "object" ||
    !("adminKey" in config) ||
    typeof config.adminKey !== "string"
  )
    throw new Error("Missing disposable deployment credentials.");

  const response = await fetch(`${runtime.url}/api/${endpoint}`, {
    method: "POST",
    headers: {
      authorization: `Convex ${config.adminKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      format: "convex_encoded_json",
      ...(endpoint === "run_test_function"
        ? { adminKey: config.adminKey }
        : {}),
      ...payload,
    }),
  });

  const result: unknown = await response.json();

  if (
    !response.ok ||
    !result ||
    typeof result !== "object" ||
    !("value" in result)
  )
    throw new Error(`Deployment ${endpoint} failed (${response.status}).`);

  return result.value;
}

async function launch(name: string) {
  const { scope, lead } = await project(name);

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [
      profile("Finch", "Review release notes"),
      profile("Cove", "Review release notes"),
    ],
    tasks: ["Review the release notes"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const members = await client.query(api.projects.members, scope);

  const finch = members.find((bot) => bot.profile.name === "Finch");
  const cove = members.find((bot) => bot.profile.name === "Cove");

  if (!finch || !cove) throw new Error("Missing workers");

  const post = (body: string, task = true) =>
    client.mutation(api.feed.submit, {
      actor: scope,
      body,
      task,
      requestId: crypto.randomUUID(),
    });

  const read = async (postId: Id<"posts">) => {
    const saved = (await client.query(api.feed.view, scope)).find(
      (row) => row._id === postId,
    );

    if (!saved) throw new Error("Missing post");

    return saved;
  };

  return { scope, lead, finch, cove, post, read };
}

const overload = { error: "HTTP 503: server overloaded", transient: true };

function recoveryState(agentId: Id<"agents">, scheduled?: string) {
  return deploymentRequest("run_test_function", {
    args: { agentId, scheduled },
    bundle: {
      path: "testQuery.js",
      source: `import { query } from "convex:/_system/repl/wrappers.js";
      export default query({ handler: async (ctx, { agentId, scheduled }) => {
        const agent = await ctx.db.get("agents", agentId);
        const { status, task, retryCount, retryAfter, retryId, chatRetry } = agent;
        const id = scheduled ?? retryId;
        const job = id && await ctx.db.system.get("_scheduled_functions", id);
        const thread = await ctx.db.query("threads").withIndex("by_state", q =>
          q.eq("agentId", agentId)).first();
        return { status, task, retryCount, retryAfter, retryId, chatRetry,
          scheduled: job?.state.kind, thread: thread?.state };
      } });`,
    },
  });
}

function runRecovery(agentId: Id<"agents">, chat = false) {
  return deploymentRequest("mutation", {
    path: getFunctionName(internal.conversation.recovery.recover),
    args: [{ agentId, chat }],
  });
}

test("a provider outage queues the same private thread with its latest work intact", async () => {
  const { scope, lead } = await launch("Thread recovery");

  const agentId = lead._id;

  await client.mutation(api.chat.send, {
    ...scope,
    body: "Check the latest build",
    requestId: "check",
  });

  const chat = await take(agentId, true);

  const threadId = await client.mutation(api.threads.start, {
    actor: chat.actor,
    requestId: "build",
    instruction: "Check the latest build",
    threadId: null,
  });

  const { actor } = await take(agentId);

  const log = new Transcript(client, actor);

  log.call("build", "shell", "build");

  log.result("build", "Build completed");

  await log.flush();

  await client.mutation(api.runner.finish, { actor, ...overload });

  await client.mutation(api.chat.deliver, {
    actor: chat.actor,
    requestId: "ack",
    body: "I’ll check.",
    final: true,
  });

  await client.mutation(api.runner.finish, { actor: chat.actor });

  expect(await recoveryState(agentId)).toMatchObject({
    status: "idle",
    thread: "queued",
    retryCount: 1,
    scheduled: "pending",
  });

  await runRecovery(agentId);

  const next = await take(agentId);

  expect(next.job.thread?.id).toBe(threadId);
  expect(next.job.checkpoint).toContain("Build completed");

  await client.mutation(api.runner.finish, {
    actor: next.actor,
    summary: "Built",
  });

  await clearProject(scope, "delete");
});

test("a transient feed failure keeps the claimed task and resets the budget on success", async () => {
  const { scope, finch, read, post } = await launch("Claim recovery");

  const agentId = finch._id;

  const { actor } = await take(agentId);

  const [ask] = await client.mutation(api.feed.doomscroll, { actor });

  if (!ask) throw new Error("Missing task");

  await client.mutation(api.feed.respond, {
    actor,
    postId: ask._id,
    action: "claim",
    body: "Reviewing the notes",
    requestId: "claim",
  });

  await client.mutation(api.runner.finish, { actor, ...overload });

  await post("@Finch check the release too", false);

  expect(await recoveryState(agentId)).toMatchObject({
    status: "idle",
    task: ask._id,
    retryCount: 1,
    scheduled: "pending",
  });

  expect((await read(ask._id)).owner).toBe(agentId);

  await runRecovery(agentId);

  const next = await take(agentId);

  expect(next.job.agent.task).toBe(ask._id);

  await client.mutation(api.runner.finish, { actor: next.actor });

  expect(await recoveryState(agentId)).not.toHaveProperty("retryCount");

  await clearProject(scope, "delete");
});

test("after six failed recoveries Resume restarts only the failed orchestrator", async () => {
  const { scope, lead } = await project("Exhausted retries");

  const agentId = lead._id;

  await client.mutation(api.projects.save, {
    ...scope,
    profile: profile("Cove"),
  });

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const members = () => client.query(api.projects.members, scope);

  const sibling = (await members()).find((bot) => !bot.lead);

  const last = await [1, 2, 3, 4, 5, 6].reduce(async (previous, retryCount) => {
    const { actor } = await previous;

    await client.mutation(api.runner.finish, { actor, ...overload });

    expect(await recoveryState(agentId)).toMatchObject({
      retryCount,
      scheduled: "pending",
    });

    await runRecovery(agentId);

    return take(agentId);
  }, take(agentId));

  await client.mutation(api.runner.finish, { actor: last.actor, ...overload });

  expect((await members()).find((bot) => bot.lead)).toMatchObject({
    status: "error",
    error: overload.error,
  });

  await client.mutation(api.members.resume, { ...scope, agentId });

  const resumed = await take(agentId);

  await client.mutation(api.members.resume, { ...scope, agentId });

  expect(resumed.job.mode).toBe("kickoff");

  expect((await members()).find((bot) => !bot.lead)).toEqual(sibling);

  expect(await recoveryState(agentId)).toEqual({ status: "running" });

  await clearProject(scope, "delete");
});

test("pausing cancels scheduled retries and stale recovery cannot wake a paused agent", async () => {
  const { scope, lead } = await project("Pause recovery");

  const agentId = lead._id;

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(agentId);

  const earliest = Date.now() + 45_000;

  await client.mutation(api.runner.finish, {
    actor,
    ...overload,
    retryAfterMs: 45_000,
  });

  const state = await recoveryState(agentId);

  if (
    !state ||
    typeof state !== "object" ||
    !("retryId" in state) ||
    typeof state.retryId !== "string"
  )
    throw new Error("No scheduled retry");

  if (!("retryAfter" in state) || typeof state.retryAfter !== "number")
    throw new Error("Missing recovery deadline");

  expect(state.retryAfter).toBeGreaterThanOrEqual(earliest);

  await client.mutation(api.projects.setRunning, { ...scope, running: false });

  await runRecovery(agentId);

  expect(await recoveryState(agentId, state.retryId)).toEqual({
    status: "idle",
    scheduled: "canceled",
  });

  await clearProject(scope, "delete");
});

test("a delayed chat retains incoming messages without blocking work or replaying a final reply", async () => {
  const { scope, finch } = await launch("Conversation recovery");

  const agentId = finch._id;

  const send = (body: string) =>
    client.mutation(api.chat.send, {
      ...scope,
      agentId,
      body,
      requestId: body,
    });

  await send("First question");

  const { actor } = await take(agentId, true);

  await client.mutation(api.runner.finish, { actor, ...overload });

  await send("Second question");

  const work = await take(agentId);

  await client.mutation(api.runner.finish, { actor: work.actor });

  await expect(take(agentId, true)).rejects.toThrow("No work queued");

  await runRecovery(agentId, true);

  const resumed = await take(agentId, true);

  expect(
    resumed.job.chat.filter((row) => row.pending).map((row) => row.body),
  ).toEqual(["First question", "Second question"]);

  await client.mutation(api.chat.deliver, {
    actor: resumed.actor,
    body: "Both checked",
    requestId: "done",
    final: true,
  });

  await client.mutation(api.runner.finish, {
    actor: resumed.actor,
    ...overload,
  });

  expect(await recoveryState(agentId)).not.toHaveProperty("chatRetry");

  await clearProject(scope, "delete");
});

describe("feed mentions", () => {
  test("matches complete handles and deduplicates case variants", () => {
    const names = ["Atlas", "Atlas2", "Finch", "Atlas-dev"];

    for (const suffix of [".", "...", "?", ","])
      expect(
        extractMentions(`Can you check the build, @Atlas${suffix}`, names),
      ).toEqual(["Atlas"]);

    expect(extractMentions("@Atlas2", names)).toEqual(["Atlas2"]);

    expect(extractMentions("@Atlas2", ["Atlas"])).toEqual([]);

    expect(
      extractMentions("@Atlas? hey @ATLAS2, @atlas @Atlas-dev (@finch)", names),
    ).toEqual(["Atlas", "Atlas2", "Atlas-dev", "Finch"]);

    expect(
      extractMentions(
        "dev@atlas.com dev@atlas .@Atlas -@Atlas _@Atlas @atlas.com @Atlas3 @Atlas_dev @Atlas-next",
        names,
      ),
    ).toEqual([]);
  });

  test("a direct tag stays ahead of active work past the cursor until the reply succeeds", async () => {
    const { scope, finch, post, read } = await launch("Direct question");

    const { actor, job } = await take(finch._id);

    const { tools, scroll, repliedPosts } = swarmTools(
      client,
      job,
      actor,
      root,
      new AbortController().signal,
    );

    const [ask] = await scroll();

    if (!ask) throw new Error("Missing initial task");

    const call = { toolCallId: "start", messages: [], context: {} };

    await tools.reply.execute(
      { postId: ask.postId, body: "on it", status: "start", images: null },
      call,
    );

    const postId = await post("@finch, what is the latest build?");

    await post("New notes are available", false);

    expect((await read(postId)).pendingMentions).toEqual([finch._id]);

    expect((await scroll())[0]).toMatchObject({
      postId,
      mentionedYou: true,
      teammateMentionedYou: false,
    });

    expect((await scroll()).map((row) => row.postId)).toEqual([
      postId,
      ask.postId,
    ]);

    await expect(
      tools.reply.execute(
        { postId, body: "on it", status: "start", images: null },
        { ...call, toolCallId: "second-start" },
      ),
    ).rejects.toThrow("current ask");

    expect(repliedPosts.has(postId)).toBe(false);

    expect((await read(postId)).pendingMentions).toEqual([finch._id]);

    await tools.reply.execute(
      { postId, body: "build 42 passed", status: null, images: null },
      { ...call, toolCallId: "answer" },
    );

    expect(repliedPosts.has(postId)).toBe(true);

    expect((await read(postId)).pendingMentions).toBeUndefined();

    expect(await client.query(api.runner.permission, { actor })).toBe(
      ask.postId,
    );

    await clearProject(scope, "delete");
  });

  test("only a tagged reader reserves the ask and both tagged agents can answer", async () => {
    const { scope, lead, finch, cove, post, read } =
      await launch("Shared question");

    const postId = await post("@Atlas @Finch could you both review this?");

    const third = await take(cove._id);

    const [first] = await client.mutation(api.feed.doomscroll, {
      actor: third.actor,
    });

    expect(first?._id).toBe(postId);

    expect((await read(postId)).reader).toBeUndefined();

    const atlas = await take(lead._id);

    const worker = await take(finch._id);

    const [reserved] = await client.mutation(api.feed.doomscroll, {
      actor: atlas.actor,
    });

    const [alsoTagged] = await client.mutation(api.feed.doomscroll, {
      actor: worker.actor,
    });

    for (const item of [reserved, alsoTagged]) {
      expect(item?._id).toBe(postId);

      expect(item?.reader).toBe(lead._id);
    }

    const reply = { postId, action: "reply" as const };

    await expect(
      client.mutation(api.feed.respond, {
        ...reply,
        actor: worker.actor,
        status: "start",
        body: "on it",
        requestId: "start",
      }),
    ).rejects.toThrow("Another bot");

    await client.mutation(api.feed.respond, {
      ...reply,
      actor: worker.actor,
      body: "the notes are accurate",
      requestId: "first",
    });

    expect((await read(postId)).pendingMentions).toEqual([lead._id]);

    await client.mutation(api.feed.respond, {
      ...reply,
      actor: scope,
      body: "@Finch and the build?",
      requestId: "again",
    });

    expect((await read(postId)).pendingMentions).toEqual([lead._id, finch._id]);

    await Promise.all([
      client.mutation(api.feed.respond, {
        ...reply,
        actor: atlas.actor,
        body: "the build passed",
        requestId: "atlas",
      }),
      competitor.mutation(api.feed.respond, {
        ...reply,
        actor: worker.actor,
        body: "the build passed",
        requestId: "finch",
      }),
    ]);

    const saved = await read(postId);

    expect(saved.pendingMentions).toBeUndefined();

    const authors = saved.comments
      .filter((row) => row.body === "the build passed")
      .map((row) => row.author);

    expect(new Set(authors)).toEqual(new Set([lead._id, finch._id]));

    await clearProject(scope, "delete");
  });

  test("several tagged asks survive repeated reads without taking multiple reservations", async () => {
    const { scope, finch, post } = await launch("Several questions");

    const ids = await Promise.all([
      post("@Finch how is the build?"),
      post("@Finch what changed?"),
      post("one more thing @Finch"),
    ]);

    const { actor } = await take(finch._id);

    const first = await client.mutation(api.feed.doomscroll, { actor });

    const next = await client.mutation(api.feed.doomscroll, { actor });

    for (const posts of [first, next]) {
      expect(new Set(posts.slice(0, 3).map((item) => item._id))).toEqual(
        new Set(ids),
      );

      expect(posts.filter((item) => item.reader === finch._id)).toHaveLength(1);
    }

    await client.mutation(api.runner.finish, { actor });

    await clearProject(scope, "delete");
  });

  test("patrol recovers a seen operator reply even while the tagged worker owns another task", async () => {
    const { scope, finch, post, read } = await launch("Reply recovery");

    const { actor } = await take(finch._id);

    const [ask] = await client.mutation(api.feed.doomscroll, { actor });

    if (!ask) throw new Error("Missing initial task");

    await client.mutation(api.feed.respond, {
      actor,
      postId: ask._id,
      action: "claim",
      body: "reviewing",
      requestId: "claim",
    });

    const postId = await post("Build 42", false);

    await client.mutation(api.feed.respond, {
      actor: scope,
      postId,
      action: "reply",
      body: "@Finch did it pass?",
      requestId: "question",
    });

    expect(await read(postId)).toMatchObject({
      state: "update",
      pendingMentions: [finch._id],
    });

    await client.mutation(api.feed.doomscroll, { actor });

    await client.mutation(api.runner.finish, { actor });

    await deploymentRequest("mutation", {
      path: "_system/frontend/patchDocumentsFields:default",
      args: [{ table: "agents", ids: [finch._id], fields: { status: "idle" } }],
    });

    const members = await client.query(api.projects.members, scope);

    expect(members.find((bot) => bot._id === finch._id)).toMatchObject({
      status: "idle",
      task: ask._id,
    });

    const patrol = () =>
      deploymentRequest("mutation", {
        path: getFunctionName(internal.runner.patrol),
        args: [{ projectId: scope.projectId }],
      });

    await patrol();

    const resumed = await take(finch._id);

    expect(
      (await client.mutation(api.feed.doomscroll, { actor: resumed.actor }))[0]
        ?._id,
    ).toBe(postId);

    await client.mutation(api.feed.respond, {
      actor: resumed.actor,
      postId: ask._id,
      action: "complete",
      body: "reviewed",
      requestId: "done",
    });

    await client.mutation(api.runner.finish, { actor: resumed.actor });

    await patrol();

    const recovered = await take(finch._id);

    expect(
      (
        await client.mutation(api.feed.doomscroll, { actor: recovered.actor })
      )[0]?._id,
    ).toBe(postId);

    await clearProject(scope, "delete");
  });

  test("only the orchestrator can tag a worker in posts and replies", async () => {
    const { scope, lead, finch, cove, post } = await launch("Tag authority");

    const worker = await take(finch._id);

    const thread = await post("Sampler latency", false);

    const atlas = await take(lead._id);

    const publish = (actor: typeof worker.actor, body: string) =>
      client.mutation(api.feed.submit, { actor, body, requestId: body });

    const reply = (actor: typeof worker.actor, body: string) =>
      client.mutation(api.feed.respond, {
        actor,
        postId: thread,
        action: "reply",
        body,
        requestId: body,
      });

    await expect(publish(worker.actor, "@Cove can you help?")).rejects.toThrow(
      "Do not @tag other agents",
    );

    await expect(reply(worker.actor, "latency is high @cOVe")).rejects.toThrow(
      "Do not @tag other agents",
    );

    await expect(reply(worker.actor, "@Atlas an idea")).rejects.toThrow(
      "Do not @tag other agents",
    );

    const scoped = await publish(
      worker.actor,
      "installed @types/node and @radix-ui",
    );

    const direct = await publish(
      atlas.actor,
      "@Cove calibrate chromatic aberration",
    );

    await reply(atlas.actor, "latency spike @Cove");

    const preview = await client.query(api.feed.view, {
      ...scope,
      agentId: cove._id,
    });

    expect(preview.some((row) => row._id === scoped)).toBe(false);

    for (const id of [direct, thread])
      expect(preview.find((row) => row._id === id)?.match?.reasons).toContain(
        "Tagged by orchestrator",
      );

    const recipient = await take(cove._id);

    const { scroll } = swarmTools(
      client,
      recipient.job,
      recipient.actor,
      root,
      new AbortController().signal,
    );

    const posts = await scroll();

    for (const postId of [direct, thread])
      expect(posts.find((row) => row.postId === postId)).toMatchObject({
        mentionedYou: false,
        teammateMentionedYou: true,
      });

    expect((await scroll()).some((row) => row.teammateMentionedYou)).toBe(
      false,
    );

    await clearProject(scope, "delete");
  });

  test("operator tags bypass an unrelated specialist's gate until answered", async () => {
    const { scope, docs, submit, view } =
      await specialists("Operator override");

    const postId = await submit("@Docs projectile gravity");

    expect((await view(docs))[0]?.match?.reasons).toContain(
      "Tagged by operator",
    );

    const { job, actor } = await take(docs);

    const { scroll } = swarmTools(
      client,
      job,
      actor,
      root,
      new AbortController().signal,
    );

    expect((await scroll())[0]).toMatchObject({
      postId,
      mentionedYou: true,
      teammateMentionedYou: false,
    });

    await clearProject(scope, "delete");
  });

  test("the orchestrator sees untagged suggestions before routine updates", async () => {
    const { scope, lead, finch, post } = await launch("Worker suggestions");

    const { actor } = await take(finch._id);

    const update = await post("Last week's numbers", false);

    const atlas = await take(lead._id);

    const { scroll } = swarmTools(
      client,
      atlas.job,
      atlas.actor,
      root,
      new AbortController().signal,
    );

    await scroll();

    const idea = await client.mutation(api.feed.submit, {
      actor,
      body: "could we cache the compiled templates?",
      requestId: "idea",
    });

    await client.mutation(api.feed.submit, {
      actor,
      body: "I finished the regressions report",
      requestId: "routine",
    });

    await client.mutation(api.feed.respond, {
      actor,
      postId: update,
      action: "reply",
      body: "the numbers are ready",
      requestId: "ping",
    });

    const posts = await scroll();

    expect(posts[0]).toMatchObject({
      postId: idea,
      teammateMentionedYou: false,
      mentionedYou: false,
    });

    expect(posts.find((item) => item.postId === update)).toMatchObject({
      teammateMentionedYou: false,
      mentionedYou: false,
    });

    await clearProject(scope, "delete");
  });
});

async function specialists(name: string) {
  const { scope, lead } = await project(name);

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [
      profile("Physics", "Projectile gravity velocity collisions"),
      profile("Audio", "Sound effects music mixer"),
      profile("Docs", "Technical documentation tutorials"),
    ],
    tasks: ["@Physics calibrate the pendulum"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const members = () => client.query(api.projects.members, scope);

  const roster = await members();

  function member(handle: string) {
    const agent = roster.find((item) => item.profile.name === handle);

    if (!agent) throw new Error(`Missing ${handle}`);

    return agent._id;
  }

  const physics = member("Physics");
  const audio = member("Audio");
  const docs = member("Docs");

  const { actor } = await take(physics);

  const scroll = (reader: typeof actor) =>
    client.mutation(api.feed.doomscroll, { actor: reader });

  const [kickoffTask] = await scroll(actor);

  if (!kickoffTask) throw new Error("Missing kickoff");

  const transition = (action: "claim" | "complete") =>
    client.mutation(api.feed.respond, {
      actor,
      action,
      body: "calibrated",
      postId: kickoffTask._id,
      requestId: action,
    });

  await transition("claim");

  await transition("complete");

  await client.mutation(api.runner.finish, { actor });

  expect(
    await client.mutation(api.runner.acquire, {
      token: host,
      actor: { agentId: physics, key: crypto.randomUUID() },
    }),
  ).toBeNull();

  const submit = (
    body: string,
    author: typeof actor | typeof scope = scope,
    task = false,
  ) =>
    client.mutation(api.feed.submit, {
      actor: author,
      body,
      task,
      requestId: crypto.randomUUID(),
    });

  const view = (agentId: Id<"agents">) =>
    client.query(api.feed.view, { ...scope, agentId });

  const queued = async () =>
    (await members())
      .filter((agent) => agent.status === "queued")
      .map((agent) => agent.profile.name)
      .toSorted();

  const summary = async (id: Id<"agents">) =>
    (await members()).find((agent) => agent._id === id)?.algorithm;

  return {
    scope,
    lead,
    physics,
    audio,
    docs,
    scroll,
    submit,
    view,
    queued,
    summary,
  };
}

test("agent activity combines original posts, replies and feedback newest first without counting retries", async () => {
  const { scope, finch, cove, post } = await launch("Agent activity");

  const other = await project("Separate activity");

  const address = { ...scope, agentId: finch._id };
  const list = () => client.query(api.algorithm.activity.list, address);

  const { actor } = await take(finch._id);

  const peer = await take(cove._id);

  const target = await client.mutation(api.feed.submit, {
    actor: peer.actor,
    body: "cached release notes",
    requestId: "target",
  });

  const detail = await client.mutation(api.feed.respond, {
    actor: peer.actor,
    postId: target,
    body: "archive details",
    action: "reply",
    requestId: "detail",
  });

  const operatorPost = await post("review request", false);

  const announcement = {
    actor,
    body: "new release diagram",
    diagram: ["draft", "release"],
    requestId: "publish",
  };

  const published = await client.mutation(api.feed.submit, announcement);

  await client.mutation(api.feed.submit, announcement);

  const reply = {
    actor,
    action: "reply" as const,
    postId: target,
    body: "checked the archive",
    requestId: "reply",
  };

  const commentId = await client.mutation(api.feed.respond, reply);

  await client.mutation(api.feed.respond, reply);

  const like = { actor, postId: target, commentId: detail, liked: true };

  await client.mutation(api.feed.like, like);

  await client.mutation(api.feed.like, like);

  await client.mutation(api.feed.like, { ...like, liked: false });

  await client.mutation(api.feed.like, {
    actor,
    postId: operatorPost,
    liked: false,
    vote: "dislike",
  });

  const reaction = {
    actor,
    postId: target,
    commentId: detail,
    emoji: "👍",
    reacted: true,
  };

  await client.mutation(api.timeline.react, reaction);

  await client.mutation(api.timeline.react, reaction);

  await client.mutation(api.timeline.react, { ...reaction, reacted: false });

  const actions = await list();

  expect(actions.map((action) => action.kind)).toEqual([
    "react",
    "dislike",
    "like",
    "reply",
    "post",
  ]);

  expect(actions[0]).toMatchObject({
    emoji: reaction.emoji,
    commentId: detail,
    postId: target,
    targetAuthorName: "Cove",
    targetExcerpt: "archive details",
  });

  expect(actions[1]).toMatchObject({
    postId: operatorPost,
    targetExcerpt: "review request",
  });

  expect(actions[1]?.targetAuthorName).toBeUndefined();

  expect(actions[2]).toMatchObject({
    commentId: detail,
    targetAuthorName: "Cove",
    targetExcerpt: "archive details",
  });

  expect(actions[3]).toMatchObject({
    commentId,
    postId: target,
    body: reply.body,
    targetAuthorName: "Cove",
    targetExcerpt: "cached release notes",
  });

  expect(actions[4]).toMatchObject({
    postId: published,
    body: announcement.body,
    hasDiagram: true,
  });

  await expect(
    client.query(api.algorithm.activity.list, {
      ...other.scope,
      agentId: finch._id,
    }),
  ).rejects.toThrow("Bot not found");

  await expect(
    client.query(api.algorithm.activity.list, { ...address, token: host }),
  ).rejects.toThrow("reconnect");

  await clearProject(scope, "reset");

  expect(await list()).toEqual([]);

  await clearProject(scope, "delete");

  await clearProject(other.scope, "delete");
});

describe("post and reply feedback", () => {
  test("each actor has one vote per item and can react to a reply independently", async () => {
    const { scope, finch, post, read } = await launch("Reply feedback");

    const postId = await post("@Finch review this summary", false);

    const commentId = await client.mutation(api.feed.respond, {
      actor: scope,
      postId,
      action: "reply",
      body: "comparison charts",
      requestId: "charts",
    });

    const { actor, job } = await take(finch._id);

    const { tools, scroll } = swarmTools(
      client,
      job,
      actor,
      root,
      new AbortController().signal,
    );

    const call = { toolCallId: "vote", messages: [], context: {} };
    const reply = { postId, commentId };
    const parent = { postId, commentId: null };
    const reaction = { ...reply, emoji: "👍", reacted: true };

    expect(await tools.like.execute({ ...parent, liked: true }, call)).toBe(1);

    expect(
      await tools.dislike.execute({ ...parent, disliked: true }, call),
    ).toBe(1);

    expect(
      await tools.dislike.execute({ ...reply, disliked: true }, call),
    ).toBe(1);

    expect((await scroll())[0]?.comments[0]).toMatchObject({
      commentId,
      likes: 0,
      liked: false,
      dislikes: 1,
      disliked: true,
    });

    expect(await tools.like.execute({ ...reply, liked: true }, call)).toBe(1);

    expect(
      await client.mutation(api.feed.like, {
        actor: scope,
        ...reply,
        liked: false,
        vote: "dislike",
      }),
    ).toBe(1);

    expect(await tools.react.execute(reaction, call)).toBe(1);

    expect(await tools.react.execute(reaction, call)).toBe(1);

    expect(
      await client.mutation(api.timeline.react, { actor: scope, ...reaction }),
    ).toBe(2);

    const [thread] = await scroll();

    expect(thread).toMatchObject({
      postId,
      likes: 0,
      liked: false,
      dislikes: 1,
      disliked: true,
      reactions: [],
    });

    expect(thread?.comments[0]).toMatchObject({
      commentId,
      likes: 1,
      liked: true,
      dislikes: 1,
      disliked: false,
      reactions: [
        {
          emoji: reaction.emoji,
          count: 2,
          reacted: true,
          by: ["Finch", "Operator"],
        },
      ],
    });

    expect(
      await tools.react.execute({ ...reaction, reacted: false }, call),
    ).toBe(1);

    expect(
      await client.mutation(api.timeline.react, {
        actor: scope,
        ...reaction,
        reacted: false,
      }),
    ).toBe(0);

    expect(
      await client.mutation(api.feed.like, {
        actor: scope,
        ...reply,
        liked: false,
        vote: "none",
      }),
    ).toBe(1);

    expect(
      await tools.dislike.execute({ ...parent, disliked: false }, call),
    ).toBe(0);

    const saved = await read(postId);

    expect(saved.dislikes).toEqual([]);

    expect(saved.comments[0]).toMatchObject({
      likes: [finch._id],
      dislikes: [],
      reactions: [],
    });

    await clearProject(scope, "delete");
  });

  test("votes and reactions reject replies from a different post and private task actions", async () => {
    const { scope, finch, post } = await launch("Feedback scope");

    const { actor } = await take(finch._id);

    const [ask] = await client.mutation(api.feed.doomscroll, { actor });

    if (!ask) throw new Error("Missing ask");

    const claim = await client.mutation(api.feed.respond, {
      actor,
      postId: ask._id,
      action: "claim",
      body: "reviewing",
      requestId: "claim",
    });

    const reply = await client.mutation(api.feed.respond, {
      actor: scope,
      postId: await post("Elsewhere", false),
      action: "reply",
      body: "details",
      requestId: "details",
    });

    await Promise.all(
      [claim, reply].map(async (commentId) => {
        const target = { actor, postId: ask._id, commentId };

        await expect(
          client.mutation(api.feed.like, { ...target, liked: true }),
        ).rejects.toThrow("Reply not found");

        await expect(
          client.mutation(api.timeline.react, {
            ...target,
            emoji: "👍",
            reacted: true,
          }),
        ).rejects.toThrow("Reply not found");
      }),
    );

    await clearProject(scope, "delete");
  });
});

describe("adaptive worker feeds", () => {
  test("the three latest updates are readable without waking a specialist or reserving an unrelated ask", async () => {
    const { scope, audio, submit, queued, view, scroll } =
      await specialists("Latest updates");

    await Promise.all([
      submit("projectile velocity"),
      submit("trajectory physics"),
    ]);

    const third = await submit("collision physics");

    const fourth = await submit("gravity simulation");

    const ask = await submit("calibrate projectile gravity", scope, true);

    expect(await queued()).toEqual(["Atlas", "Physics"]);

    const preview = await view(audio);

    await client.mutation(api.chat.send, {
      ...scope,
      agentId: audio,
      body: "Check the mixer",
      requestId: "private",
    });

    const chat = await take(audio, true);

    await client.mutation(api.threads.start, {
      actor: chat.actor,
      threadId: null,
      instruction: "Check the mixer",
      requestId: "inspect",
    });

    const { actor } = await take(audio);

    for (const rows of [preview, await scroll(actor)]) {
      expect(rows.map((row) => row._id)).toEqual([ask, fourth, third]);

      for (const row of rows)
        expect(row.match?.reasons).toEqual(["Latest update"]);
    }

    const persisted = (await client.query(api.feed.view, scope)).find(
      (row) => row._id === ask,
    );

    expect(persisted?.state).toBe("open");
    expect(persisted?.reader).toBeUndefined();

    await clearProject(scope, "delete");
  });

  test("a dislike immediately suppresses noise while a liked reply teaches its own topic", async () => {
    const { scope, docs, submit, summary, scroll, queued, view } =
      await specialists("Vote tuning");

    const noise = await submit("Docs: repetitive announcements");

    const useful = await submit("Tutorial formatting");

    const commentId = await client.mutation(api.feed.respond, {
      actor: scope,
      postId: useful,
      action: "reply",
      body: "quaternion interpolation",
      requestId: "detail",
    });

    const { actor, job } = await take(docs);

    const { tools } = swarmTools(
      client,
      job,
      actor,
      root,
      new AbortController().signal,
    );

    const call = { toolCallId: "curate", messages: [], context: {} };

    expect(new Set((await scroll(actor)).map((row) => row._id))).toEqual(
      new Set([noise, useful]),
    );

    const dislike = { postId: noise, commentId: null, disliked: true };

    await tools.dislike.execute(dislike, call);

    await tools.dislike.execute(dislike, call);

    const negative = await summary(docs);

    expect(negative?.skipped).toBe(1);
    expect(negative?.mutedTerms).toContain("repetitive");
    expect(negative?.threshold).toBeCloseTo(0.37);

    const repeated = await submit("Docs: repetitive announcements again");

    expect(
      (await view(docs)).find((row) => row._id === repeated)?.match?.reasons,
    ).toEqual(["Latest update"]);

    await tools.like.execute({ postId: useful, commentId, liked: true }, call);

    await client.mutation(api.runner.finish, { actor });

    const positive = await summary(docs);

    expect(positive?.skipped).toBe(1);
    expect(positive?.engaged).toBe(1);
    expect(positive?.topTerms).toContain("quaternion");
    expect(positive?.topTerms).not.toContain("tutorial");
    expect(positive?.threshold).toBeCloseTo(0.355);

    const next = await submit("quaternion interpolation formula");

    expect(await queued()).toContain("Docs");

    expect(
      (await scroll((await take(docs)).actor)).map((item) => item._id),
    ).toEqual([next]);

    await clearProject(scope, "delete");
  });

  test("only the matching worker and orchestrator wake for a specialist update", async () => {
    const { scope, lead, physics, audio, docs, submit, view, queued, scroll } =
      await specialists("Selective delivery");

    const postId = await submit(
      "tuned projectile gravity in src/physics/ballistics.ts",
    );

    expect(await queued()).toEqual(["Atlas", "Physics"]);

    const [match] = await view(physics);

    expect(match?._id).toBe(postId);
    expect(match?.match?.score).toBeGreaterThan(0);

    expect(match?.match?.reasons.join(" ")).toContain(
      "Matches responsibilities",
    );

    expect(
      (await client.query(api.feed.view, scope))[0]?.match,
    ).toBeUndefined();

    const atlas = await take(lead._id);

    const tagged = await submit("@Audio @Docs synchronize", atlas.actor);

    await Promise.all(
      [audio, docs].map(async (id) => {
        const { actor } = await take(id);

        expect((await scroll(actor)).map((post) => post._id)).toEqual([tagged]);

        expect((await scroll(actor))[0]?.match?.reasons).toEqual([
          "Latest update",
        ]);
      }),
    );

    await clearProject(scope, "delete");
  });

  test("a worker's own post attracts future related updates from peers", async () => {
    const { scope, physics, audio, docs, submit, view, scroll, queued } =
      await specialists("Emerging interests");

    await submit("Audio mixer");

    const sound = await take(audio);

    await scroll(sound.actor);

    await submit("reverb filter dsp", sound.actor);

    await client.mutation(api.runner.finish, { actor: sound.actor });

    await submit("Projectile trajectory");

    const peer = await take(physics);

    const postId = await submit("reverb filter coefficients", peer.actor);

    expect(await queued()).toContain("Audio");

    expect((await view(docs))[0]?.match?.reasons).toEqual(["Latest update"]);

    expect(
      (await scroll((await take(audio)).actor)).map((item) => item._id),
    ).toEqual([postId]);

    await clearProject(scope, "delete");
  });

  test("likes and replies reinforce topics without double counting retries, then reset clears learning", async () => {
    const { scope, docs, physics, submit, summary, scroll, view } =
      await specialists("Reinforcement");

    await submit("Physics collision");

    const peer = await take(physics);

    const postId = await submit("Docs: quaternion interpolation", peer.actor);

    const { actor } = await take(docs);

    await scroll(actor);

    const like = { actor, postId, liked: true };

    await Promise.all([
      client.mutation(api.feed.like, like),
      competitor.mutation(api.feed.like, like),
    ]);

    await client.mutation(api.feed.respond, {
      actor,
      postId,
      action: "reply",
      body: "quaternion tutorial draft",
      requestId: "reply",
    });

    await client.mutation(api.runner.finish, { actor });

    const learned = await summary(docs);

    expect(learned?.engaged).toBe(2);
    expect(learned?.skipped).toBe(0);
    expect(learned?.topTerms).toContain("quaternion");
    expect(learned?.threshold).toBeLessThan(0.34);

    const next = await submit("quaternion interpolation formula");

    expect((await view(docs)).some((row) => row._id === next)).toBe(true);

    expect(
      (await scroll((await take(docs)).actor)).map((row) => row._id),
    ).toContain(next);

    await clearProject(scope, "reset");

    expect(await summary(docs)).toBeUndefined();

    await clearProject(scope, "delete");
  });

  test("a silent skip suppresses the next similar update and a persona change starts over", async () => {
    const { scope, audio, lead, submit, summary, queued, scroll } =
      await specialists("Silent skips");

    const ignored = await submit("mixer room reflections");

    const { actor } = await take(audio);

    expect((await scroll(actor)).map((row) => row._id)).toEqual([ignored]);

    await client.mutation(api.runner.finish, { actor });

    const learned = await summary(audio);

    expect(learned?.skipped).toBe(1);
    expect(learned?.threshold).toBeGreaterThan(0.34);
    expect(learned?.mutedTerms).toContain("mixer");

    await submit("mixer room reflections improved");

    expect(await queued()).not.toContain("Audio");

    const direct = await submit(
      "@Audio synchronize",
      (await take(lead._id)).actor,
    );

    const next = await take(audio);

    expect((await scroll(next.actor)).map((row) => row._id)).toEqual([direct]);

    expect((await scroll(next.actor))[0]?.match?.reasons).toEqual([
      "Latest update",
    ]);

    await client.mutation(api.projects.save, {
      ...scope,
      agentId: audio,
      profile: profile("Audio", "Visual effects"),
    });

    expect(await summary(audio)).toBeUndefined();

    await clearProject(scope, "delete");
  });

  test("an open ask reaches its specialist, with only one idle fallback for an ambiguous ask", async () => {
    const { scope, audio, submit, queued, scroll } =
      await specialists("Ask routing");

    const ask = await submit("tune the audio mixer", scope, true);

    expect(await queued()).toEqual(["Atlas", "Audio"]);

    const { actor } = await take(audio);

    expect((await scroll(actor))[0]).toMatchObject({ _id: ask, reader: audio });

    const ambiguous = await submit(
      "investigate unusual fluctuations",
      scope,
      true,
    );

    const workers = (await client.query(api.projects.members, scope)).filter(
      (row) => !row.lead && row.status === "queued",
    );

    expect(workers).toHaveLength(1);

    const [chosen] = workers;

    if (!chosen) throw new Error("Missing fallback");

    const fallback = await take(chosen._id);

    expect((await scroll(fallback.actor))[0]).toMatchObject({
      _id: ambiguous,
      reader: chosen._id,
    });

    await clearProject(scope, "delete");
  });
});

test("agent feed cursors skip seen updates, preserve preview and surface new replies until reset", async () => {
  const { scope, lead } = await project("Read position");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [profile("Reader", "Index and export notes")],
    tasks: ["Review the notes"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const worker = (await client.query(api.projects.members, scope)).find(
    (agent) => !agent.lead,
  );

  if (!worker) throw new Error("Missing reader");

  const agentId = worker._id;

  const cursor = () =>
    deploymentRequest("run_test_function", {
      args: { agentId },
      bundle: {
        path: "testQuery.js",
        source: `import { query } from "convex:/_system/repl/wrappers.js";
        export default query({ handler: async (ctx, { agentId }) => {
          const agent = await ctx.db.get("agents", agentId);
          if (!agent) throw new Error("Missing reader");
          return agent.feedCursor ?? null;
        } });`,
      },
    });

  const update = (body: string) =>
    client.mutation(api.feed.submit, {
      actor: scope,
      body,
      task: false,
      requestId: body,
    });

  const original = await update("Index built");

  const { actor } = await take(agentId);

  const scroll = () => client.mutation(api.feed.doomscroll, { actor });

  const first = await scroll();

  const read = first.find((post) => post._id === original);

  if (!read) throw new Error("Missing first update");

  expect(await cursor()).toEqual({ activity: read.activity, postId: original });

  expect((await scroll())[0]?.match?.reasons).toEqual(["Latest update"]);

  const preview = await client.query(api.feed.view, { ...scope, agentId });

  expect(preview.map((post) => post._id)).toContain(original);

  const newer = await update("Export finished");

  expect((await scroll()).map((post) => post._id)).toEqual([newer]);

  await client.mutation(api.feed.respond, {
    actor: scope,
    postId: original,
    action: "reply",
    body: "Include archived notes too",
    requestId: "more",
  });

  const refreshed = await scroll();

  expect(refreshed.map((post) => post._id)).toEqual([original]);
  expect(refreshed[0]?.comments[0]?.body).toBe("Include archived notes too");

  expect((await scroll())[0]?.match?.reasons).toEqual(["Latest update"]);

  await clearProject(scope, "reset");

  expect(await cursor()).toBeNull();
});

test("feed patrol reopens a skipped ask after new activity but leaves idle and paused projects alone", async () => {
  const { scope, lead } = await project("Patrol");

  const patrol = () =>
    deploymentRequest("mutation", {
      path: getFunctionName(internal.runner.patrol),
      args: [{ projectId: scope.projectId }],
    });

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [profile("Scout", "Generate changelog")],
    tasks: ["Check the release notes"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const members = () => client.query(api.projects.members, scope);

  const worker = (await members()).find((agent) => !agent.lead);

  if (!worker) throw new Error("Missing worker");

  const status = async () =>
    (await members()).find((agent) => agent._id === worker._id)?.status;

  const first = await take(worker._id);

  const [ask] = await client.mutation(api.feed.doomscroll, {
    actor: first.actor,
  });

  if (!ask) throw new Error("Missing open ask");

  const newer = await client.mutation(api.feed.submit, {
    actor: scope,
    task: false,
    body: "The changelog is now generated",
    requestId: "activity",
  });

  const updates = await client.mutation(api.feed.doomscroll, {
    actor: first.actor,
  });

  expect(updates.map((post) => post._id)).toEqual([newer]);

  await client.mutation(api.runner.finish, { actor: first.actor });

  await expect(take(worker._id)).rejects.toThrow("No work queued");

  expect(await status()).toBe("idle");

  const scheduled = await patrol();

  expect(typeof scheduled).toBe("string");

  expect(await status()).toBe("queued");

  const second = await take(worker._id);

  const [revisited] = await client.mutation(api.feed.doomscroll, {
    actor: second.actor,
  });

  expect(revisited?._id).toBe(ask._id);
  expect(revisited?.reader).toBe(worker._id);

  const fallback = await client.mutation(api.feed.doomscroll, {
    actor: second.actor,
  });

  expect(fallback[0]?.match?.reasons).toEqual(["Latest update"]);

  await client.mutation(api.runner.finish, { actor: second.actor });

  await expect(take(worker._id)).rejects.toThrow("No work queued");

  expect(await patrol()).toBe(scheduled);

  expect(await status()).toBe("idle");

  await client.mutation(api.projects.setRunning, { ...scope, running: false });

  expect(await patrol()).toBeNull();

  expect(await status()).toBe("idle");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const reviewer = await take(lead._id);

  await client.mutation(api.feed.respond, {
    actor: reviewer.actor,
    postId: ask._id,
    action: "claim",
    body: "Checking notes",
    requestId: "claim",
  });

  await client.mutation(api.feed.respond, {
    actor: reviewer.actor,
    postId: ask._id,
    action: "complete",
    body: "Notes checked",
    requestId: "complete",
  });

  await client.mutation(api.runner.finish, { actor: reviewer.actor });

  await expect(take(worker._id)).rejects.toThrow("No work queued");

  expect(await patrol()).not.toBe(scheduled);

  expect(await status()).toBe("idle");

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

test("long work keeps its owner and recent results until completion, then goes idle", async () => {
  const { scope, lead } = await project("Continuity");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [profile("Cove", "Index notes"), profile("Fern", "Index archives")],
    tasks: ["Index the notes"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const [owner, teammate] = (
    await client.query(api.projects.members, scope)
  ).filter((bot) => !bot.lead);

  if (!owner || !teammate) throw new Error("Missing workers");

  const first = await take(owner._id);

  const [post] = await client.mutation(api.feed.doomscroll, {
    actor: first.actor,
  });

  if (!post) throw new Error("Expected an indexing request");

  await client.mutation(api.feed.respond, {
    actor: first.actor,
    postId: post._id,
    action: "claim",
    body: "Indexing the notes",
    requestId: "start",
  });

  const last = await [1, 2, 3, 4, 5].reduce(async (pending, batch) => {
    const { actor } = await pending;

    const stream = new Transcript(client, actor);

    stream.call("batch", "shell", { command: `index ${batch}` });

    stream.result("batch", `indexed chunk ${batch} with ${actor.key}`);

    await stream.flush();

    await client.mutation(api.runner.finish, { actor, more: true });

    const { waiting } = await client.query(api.runner.queue, { token: host });

    expect(
      waiting.filter((id) => id === owner._id || id === teammate._id),
    ).toEqual([teammate._id, owner._id]);

    const next = await take(owner._id);

    expect(next.job.checkpoint).toContain(`indexed chunk ${batch}`);
    expect(next.job.checkpoint).not.toContain(actor.key);

    expect(
      await client.query(api.runner.permission, { actor: next.actor }),
    ).toBe(post._id);

    return next;
  }, Promise.resolve(first));

  const peer = await take(teammate._id);

  expect(peer.job.checkpoint).toBeUndefined();

  expect(
    (await client.mutation(api.feed.doomscroll, { actor: peer.actor }))[0]
      ?.owner,
  ).toBe(owner._id);

  await client.mutation(api.feed.respond, {
    actor: last.actor,
    postId: post._id,
    action: "complete",
    body: "All notes indexed",
    requestId: "done",
  });

  await client.mutation(api.runner.finish, { actor: last.actor, more: true });

  await expect(take(owner._id)).rejects.toThrow("No work queued");

  expect((await client.query(api.feed.view, scope))[0]?.state).toBe("done");

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

test("racing readers get one reservation, one claim and one authorized completion", async () => {
  const { scope, lead } = await project("Forge");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(lead._id);

  await expect(take(lead._id)).rejects.toThrow("No work queued");

  await client.mutation(api.orchestrator.launch, {
    actor,
    bots: [
      profile("Cove", "Build engineer"),
      profile("Fern", "Build engineer"),
    ],
    tasks: ["Review the build"],
  });

  await client.mutation(api.runner.finish, { actor });

  const bots = (await client.query(api.projects.members, scope)).filter(
    (bot) => !bot.lead,
  );

  const [left, right] = bots;

  if (!left || !right) throw new Error("Workers missing");

  const a = await take(left._id);

  const b = await take(right._id);

  const preview = await client.query(api.feed.view, {
    ...scope,
    agentId: left._id,
  });

  const task = preview[0];

  if (!task) throw new Error("Kickoff task missing");

  expect(task.author).toBe(lead._id);

  expect((await client.query(api.feed.view, scope))[0]?.reader).toBeUndefined();

  const [first, second] = await Promise.all([
    client.mutation(api.feed.doomscroll, { actor: a.actor }),
    competitor.mutation(api.feed.doomscroll, { actor: b.actor }),
  ]);

  expect(
    [...first, ...second].filter((post) => post._id === task._id),
  ).toHaveLength(1);

  const [winner, other] = first.length
    ? ([a.actor, b.actor] as const)
    : ([b.actor, a.actor] as const);

  const claim = {
    postId: task._id,
    action: "claim" as const,
    body: "I will check regressions",
    requestId: crypto.randomUUID(),
  };

  const claims = await Promise.allSettled([
    client.mutation(api.feed.respond, { actor: winner, ...claim }),
    competitor.mutation(api.feed.respond, { actor: other, ...claim }),
  ]);

  expect(claims.map((result) => result.status)).toEqual([
    "fulfilled",
    "rejected",
  ]);

  await client.mutation(api.feed.respond, { actor: winner, ...claim });

  const queue = () => client.query(api.runner.queue, { token: host });

  expect((await queue()).waiting).not.toContain(lead._id);

  expect(await client.query(api.runner.permission, { actor: winner })).toBe(
    task._id,
  );

  await expect(
    client.query(api.runner.permission, { actor: other }),
  ).rejects.toThrow("Claim");

  const done = {
    ...claim,
    requestId: crypto.randomUUID(),
    action: "complete" as const,
    body: "Build passed",
  };

  await expect(
    client.mutation(api.feed.respond, { actor: other, ...done }),
  ).rejects.toThrow("owner");

  await client.mutation(api.feed.respond, { actor: winner, ...done });

  const [result] = await client.query(api.feed.view, scope);

  expect(result?.owner).toBe(winner.agentId);
  expect(result?.state).toBe("done");

  expect(result?.comments).toEqual([]);
  expect(result?.replies).toBe(0);

  expect((await queue()).waiting).not.toContain(lead._id);

  await client.mutation(api.feed.respond, {
    actor: winner,
    postId: task._id,
    action: "reply",
    body: "the browser build now runs offline",
    requestId: crypto.randomUUID(),
  });

  expect((await queue()).waiting).toContain(lead._id);

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

test("personalized reads yield unclaimed work and disabling the owner reopens it", async () => {
  const { scope, lead } = await project("Studio");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor,
    bots: [
      profile("Kit", "Database indexing"),
      profile("Pax", "Mobile typography"),
    ],
    tasks: ["Optimize database indexing", "Improve mobile typography"],
  });

  await client.mutation(api.runner.finish, { actor });

  const [kit, pax] = (await client.query(api.projects.members, scope)).filter(
    (bot) => !bot.lead,
  );

  if (!kit || !pax) throw new Error("No workers");

  expect(
    (await client.query(api.feed.view, { ...scope, agentId: pax._id }))[0]
      ?.body,
  ).toBe("Improve mobile typography");

  const { actor: reader } = await take(kit._id);

  const [post] = await client.mutation(api.feed.doomscroll, { actor: reader });

  if (!post) throw new Error("Task missing");

  expect(post.body).toBe("Optimize database indexing");

  await client.mutation(api.runner.finish, { actor: reader });

  expect(
    (await client.query(api.feed.view, scope)).find(
      (row) => row._id === post._id,
    )?.reader,
  ).toBeUndefined();

  const { actor: worker, job } = await take(pax._id);

  const directory = await workspace(root, job.project.directory);

  const { tools, scroll } = swarmTools(
    client,
    job,
    worker,
    directory,
    new AbortController().signal,
  );

  const [item] = await scroll();

  if (!item) throw new Error("No task reserved");

  await Promise.all([
    tools.reply.execute(
      { postId: item.postId, status: "start", body: "on it", images: null },
      { toolCallId: "claim", messages: [], context: {} },
    ),
    tools.shell.execute(
      { command: "printf 'checked' > typography" },
      { toolCallId: "inspect", messages: [], context: {} },
    ),
  ]);

  expect(await readFile(join(directory, "typography"), "utf8")).toBe("checked");

  await client.mutation(api.projects.save, {
    ...scope,
    agentId: pax._id,
    profile: { ...pax.profile, enabled: false },
  });

  const released = (await client.query(api.feed.view, scope)).find(
    (row) => row._id === item.postId,
  );

  expect(released?.state).toBe("open");
  expect(released?.owner).toBeUndefined();

  await expect(
    client.mutation(api.feed.doomscroll, { actor: worker }),
  ).rejects.toThrow("cancelled");

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

test("shell failures retain actionable feedback in tool results and activity", async () => {
  const { scope, lead } = await project("Shell diagnostics");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(lead._id);

  const stream = new Transcript(client, actor);

  const directory = await workspace(root, "shell-diagnostics");

  const signal = new AbortController().signal;

  const command = "printf 'compiler failed' >&2; exit 17";

  stream.call("build", "shell", { command });

  const result = await shell(directory, command, signal, (chunk) =>
    stream.output("build", chunk),
  );

  expect(result.code).toBe(17);
  expect(result.output).toContain("compiler failed");

  stream.shellExit("build", result.code);

  stream.result("build", result);

  const missing = join(directory, "missing");

  stream.call("spawn", "shell", { command: "pwd" });

  const failure: unknown = await shell(missing, "pwd", signal).catch(
    (error: unknown) => {
      recordPart(stream, {
        type: "tool-error",
        toolCallId: "spawn",
        toolName: "shell",
        input: { command: "pwd" },
        error,
      });

      return error;
    },
  );

  expect(describeFailure(failure)).toContain("ENOENT");

  const denied = Object.assign(new Error("Access denied"), { code: "EACCES" });

  expect(
    describeFailure(new Error("Cannot open file", { cause: denied })),
  ).toContain("EACCES");

  expect(describeFailure(denied)).toContain("Access denied");

  const input = { command: "pwd", max_output_chars: 100 };

  stream.call("invalid", "shell", input);

  recordPart(stream, {
    type: "tool-error",
    toolCallId: "invalid",
    toolName: "shell",
    input,
    error: `Invalid input for tool shell: unrecognized key max_output_chars. Bearer ${actor.key}`,
    dynamic: true,
  });

  await stream.flush();

  const rows = await client.query(api.transcript.read, {
    ...scope,
    agentId: lead._id,
  });

  const failures = rows.filter(
    (row) => row.name === "shell" && row.state === "failed",
  );

  expect(failures[0]).toMatchObject({ exitCode: 17, body: "compiler failed" });
  expect(failures[1]?.body).toContain("ENOENT");
  expect(failures[2]?.body).toContain("max_output_chars");
  expect(failures[2]?.body).not.toContain(actor.key);

  const silent = await shell(directory, "exit 9", signal);

  expect(silent.code).toBe(9);
  expect(silent.output).toContain("9");

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

test("shell edits persist inside the workspace, but parent files and symlinks cannot escape", async () => {
  const folder = await workspace(root, "shell");

  const outside = join(root, "private");

  await writeFile(outside, "outside");

  await symlink(outside, join(folder, "link"));

  await symlink(folder, join(root, "alias"));

  await expect(workspace(root, "alias")).rejects.toThrow("dedicated");

  await expect(workspace(root, "../other")).rejects.toThrow("Invalid");

  const signal = new AbortController().signal;

  const edit = await shell(
    folder,
    "printf local > result && cat result",
    signal,
  );

  expect(edit).toEqual({ code: 0, output: "local" });

  expect(await readFile(join(folder, "result"), "utf8")).toBe("local");

  const checks = await shell(
    folder,
    `ls -la && git init -q && printf 'console.log(42)' > check.js && git add check.js && git status --short && node check.js`,
    signal,
  );

  expect(checks.code).toBe(0);
  expect(checks.output).toContain("A  check.js");
  expect(checks.output).toContain("42");
  expect(checks.output).not.toContain("Operation not permitted");

  const parent = await shell(folder, "ls ..", signal);

  expect(parent.output).not.toContain("private");

  const denial = await shell(
    folder,
    `cat link '${outside}'; printf changed > link; printf changed > '${outside}'`,
    signal,
  );

  expect(denial.code).not.toBe(0);
  expect(denial.output).not.toContain("outside");

  expect(await readFile(outside, "utf8")).toBe("outside");
});

for (const kind of ["anthropic", "openai-codex"] as const) {
  test(`${kind} stays on the chosen model and rotates only among eligible subscriptions`, async () => {
    const ids = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ] as const;

    const [first, second, unsupported] = ids;
    const selection = { model: `${kind}/reasoner`, reasoning: "high" as const };

    const harness = {
      orchestrator: selection,
      agent: { model, reasoning: "low" as const },
      rotate: true,
    };

    await Promise.all(
      ids.map((id) =>
        client.mutation(api.providers.register, {
          token: host,
          id,
          provider: kind,
          label: id,
          models: [
            {
              slug: "reasoner",
              label: "Reasoner",
              efforts: id === unsupported ? ["low"] : ["low", "high"],
            },
          ],
        }),
      ),
    );

    await client.mutation(api.providers.select, { token, id: first });

    await client.mutation(api.harness.save, { token, harness });

    const { scope, lead } = await project(`Rotation ${kind}`);

    const inherited = { ...lead.profile, model: null };

    await client.mutation(api.projects.save, {
      ...scope,
      agentId: lead._id,
      profile: inherited,
    });

    await client.mutation(api.projects.setRunning, { ...scope, running: true });

    const initial = await take(lead._id);

    expect(initial.job.candidates).toEqual([first, second]);
    expect(initial.job.selection).toEqual(selection);

    await client.mutation(api.providers.update, {
      token: host,
      id: first,
      change: { kind: "limited", until: 0 },
    });

    await client.mutation(api.projects.setRunning, {
      ...scope,
      running: false,
    });

    await client.mutation(api.projects.setRunning, { ...scope, running: true });

    const rotated = await take(lead._id);

    expect(rotated.job.candidates).toEqual([second]);
    expect(rotated.job.selection).toEqual(selection);

    await client.mutation(api.orchestrator.launch, {
      actor: rotated.actor,
      bots: [{ ...profile("Ivy"), model: null }],
      tasks: ["Review the deployment"],
    });

    const worker = (await client.query(api.projects.members, scope)).find(
      (agent) => !agent.lead,
    );

    if (!worker) throw new Error("Missing worker");

    expect((await take(worker._id)).job.selection).toEqual(harness.agent);

    await client.mutation(api.projects.save, {
      ...scope,
      agentId: worker._id,
      profile: { ...worker.profile, model: selection.model, reasoning: "high" },
    });

    expect((await take(worker._id)).job.selection).toEqual(selection);

    await client.mutation(api.harness.save, {
      token,
      harness: { ...harness, rotate: false },
    });

    await client.mutation(api.projects.save, {
      ...scope,
      agentId: worker._id,
      profile: { ...worker.profile, model: selection.model, reasoning: "high" },
    });

    expect((await take(worker._id)).job.candidates).toEqual([]);

    await client.mutation(api.projects.setRunning, {
      ...scope,
      running: false,
    });

    await client.mutation(api.harness.save, {
      token,
      harness: { ...harness, orchestrator: harness.agent },
    });

    await Promise.all(
      ids.map((id) =>
        client.mutation(api.providers.update, {
          token: host,
          id,
          change: { kind: "remove" },
        }),
      ),
    );
  });
}

test("a burst replaces only uncommitted conversation work, while thread outcomes return privately for explicit delivery", async () => {
  const { lead, scope } = await project("Async");

  const send = (body: string) =>
    client.mutation(api.chat.send, {
      ...scope,
      body,
      requestId: crypto.randomUUID(),
    });

  const history = () => client.query(api.chat.history, scope);

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await send("Check the build");

  const stale = await take(lead._id, true);

  await send("Only the client");

  await expect(
    client.mutation(api.chat.deliver, {
      actor: stale.actor,
      body: "Wrong scope",
      requestId: "stale",
      final: true,
    }),
  ).rejects.toThrow("cancelled");

  const current = await take(lead._id, true);

  expect(current.job.chat.map((item) => item.body)).toEqual([
    "Check the build",
    "Only the client",
  ]);

  const transcript = new Transcript(client, current.actor);

  const { tools } = conversation(
    client,
    current.job,
    current.actor,
    transcript,
  );

  const options = { toolCallId: "ack", messages: [], context: {} };
  const ack = { body: "I’ll check the client.", end_turn: false };

  await tools.send_message.execute(ack, options);

  await tools.send_message.execute(ack, options);

  expect((await history()).filter((row) => row.fromLead)).toHaveLength(1);

  const threadId = await tools.start_thread.execute(
    { instruction: "Check client build", threadId: null },
    { ...options, toolCallId: "work" },
  );

  if (typeof threadId !== "string") throw new Error("Expected a thread ID.");

  await client.mutation(api.runner.finish, {
    actor: current.actor,
    summary: "Never deliver this draft",
  });

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [profile("Finch")],
    tasks: ["Check the server build"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const child = await take(lead._id);

  expect(child.job.thread?.id).toEqual(threadId);
  expect(child.job.chat).toEqual([]);

  await send("Did it finish?");

  const next = await take(lead._id, true);

  expect(next.job.threads[0]?.state).toBe("running");

  expect(
    await client.query(api.runner.permission, { actor: child.actor }),
  ).toEqual(threadId);

  await expect(
    client.query(api.runner.permission, { actor: next.actor }),
  ).rejects.toThrow("cancelled");

  await expect(
    client.mutation(api.chat.deliver, {
      actor: child.actor,
      body: "Leaked",
      requestId: "leak",
      final: true,
    }),
  ).rejects.toThrow("cancelled");

  const workLog = new Transcript(client, child.actor);

  workLog.call("build", "shell", { command: "bun run build" });

  workLog.result("build", "Client bundle produced");

  await workLog.flush();

  await client.mutation(api.runner.finish, { actor: child.actor, more: true });

  await client.mutation(api.runner.finish, {
    actor: child.actor,
    summary: "Stale result",
  });

  const resumed = await take(lead._id);

  expect(resumed.job.thread?.id).toEqual(threadId);
  expect(resumed.job.checkpoint).toContain("Client bundle produced");

  await client.mutation(api.runner.finish, {
    actor: resumed.actor,
    summary: "Client passed",
  });

  await client.mutation(api.chat.deliver, {
    actor: next.actor,
    body: "I’m checking.",
    requestId: "update",
    final: true,
  });

  await send("Include warnings.");

  await client.mutation(api.runner.finish, { actor: next.actor });

  const follow = await take(lead._id, true);

  expect(follow.job.reports[0]?.summary).toBe("Client passed");

  expect(
    follow.job.chat.filter((row) => row.pending).map((row) => row.body),
  ).toEqual(["Include warnings."]);

  await client.mutation(api.runner.finish, {
    actor: follow.actor,
    summary: "Private notes",
  });

  expect(
    (await history()).filter((row) => row.fromLead).map((row) => row.body),
  ).toEqual(["I’m checking.", ack.body]);

  await client.mutation(api.chat.retry, scope);

  const retry = await take(lead._id, true);

  expect(retry.job.reports[0]?.summary).toBe("Client passed");

  await client.mutation(api.chat.deliver, {
    actor: retry.actor,
    body: "Passed without warnings.",
    requestId: "result",
    final: true,
  });

  const delivery = new Transcript(client, retry.actor);

  recordPart(delivery, {
    type: "finish",
    finishReason: "tool-calls",
    rawFinishReason: undefined,
    stoppedBy: "stop-condition",
    totalUsage: {
      inputTokens: 48,
      inputTokenDetails: {
        noCacheTokens: 48,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      outputTokens: 12,
      outputTokenDetails: { textTokens: 12, reasoningTokens: 0 },
      totalTokens: 60,
    },
  });

  await delivery.flush();

  const activity = await client.query(api.transcript.read, {
    ...scope,
    agentId: lead._id,
  });

  expect(activity.at(-1)).toMatchObject({
    kind: "sent",
    body: "Passed without warnings.",
  });

  await client.mutation(api.chat.restore, { token: host });

  expect((await history()).some((row) => row.pending)).toBe(false);

  expect(
    (await client.query(api.runner.queue, { token: host })).conversations,
  ).not.toContain(lead._id);

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

test("workers acknowledge delegated work, react and follow up on the original post", async () => {
  const { scope, lead } = await project("Reactions");

  const other = await project("Separate feed");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [profile("Rio")],
    tasks: ["Check the export"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const worker = (await client.query(api.projects.members, scope)).find(
    (bot) => !bot.lead,
  );

  if (!worker) throw new Error("Missing worker");

  const { actor, job } = await take(worker._id);

  const { scroll, tools } = swarmTools(
    client,
    job,
    actor,
    root,
    new AbortController().signal,
  );

  const [post] = await scroll();

  if (!post) throw new Error("Missing request");

  const { postId } = post;
  const input = { postId, emoji: "👀", reacted: true };
  const postReaction = { ...input, commentId: null };
  const call = { toolCallId: "ack", messages: [], context: {} };

  expect(
    await client.mutation(api.timeline.react, { ...input, actor: scope }),
  ).toBe(1);

  expect(await tools.react.execute(postReaction, call)).toBe(2);

  expect(await tools.react.execute(postReaction, call)).toBe(2);

  await tools.react.execute({ ...postReaction, emoji: "🔥" }, call);

  await tools.reply.execute(
    { postId, status: "start", body: "on it", images: null },
    { ...call, toolCallId: "start" },
  );

  expect((await scroll())[0]?.reactions).toEqual([
    { emoji: "👀", count: 2, reacted: true, by: ["Operator", "Rio"] },
    { emoji: "🔥", count: 1, reacted: true, by: ["Rio"] },
  ]);

  expect((await scroll())[0]?.postId).toBe(postId);

  await expect(
    client.mutation(api.timeline.react, { ...input, actor: other.scope }),
  ).rejects.toThrow("not found");

  await expect(
    tools.react.execute({ ...postReaction, emoji: "hello" }, call),
  ).rejects.toThrow("single emoji");

  await expect(
    tools.react.execute({ ...postReaction, emoji: "🔥👀" }, call),
  ).rejects.toThrow("single emoji");

  await tools.react.execute(
    { ...postReaction, emoji: "🔥", reacted: false },
    call,
  );

  await client.mutation(api.timeline.react, {
    ...input,
    actor: scope,
    reacted: false,
  });

  expect((await client.query(api.feed.view, scope))[0]).toMatchObject({
    state: "claimed",
    owner: worker._id,
  });

  await tools.reply.execute(
    { postId, status: "done", body: "done", images: null },
    { ...call, toolCallId: "done" },
  );

  const [saved] = await client.query(api.feed.view, scope);

  expect(saved?.reactions).toEqual([{ emoji: "👀", by: [worker._id] }]);
  expect(saved?.state).toBe("done");
  expect(saved?.comments.map((row) => row.body)).toEqual(["on it", "done"]);
  expect(postProblem("Done")).toBeUndefined();

  expect(
    postProblem("got the export down to one read per file"),
  ).toBeUndefined();

  await client.mutation(api.runner.finish, { actor });

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

function storageId(value: unknown): value is Id<"_storage"> {
  return typeof value === "string" && /^[a-z0-9]+$/u.test(value);
}

test("direct steering isolates worker messages, images and background threads", async () => {
  const { scope, lead } = await project("Steering");

  const other = await project("Outside");

  const agentId = await client.mutation(api.projects.save, {
    ...scope,
    profile: profile("Nova"),
  });

  const peer = await client.mutation(api.projects.save, {
    ...scope,
    profile: profile("Echo"),
  });

  const target = { ...scope, agentId };
  const requestId = "first-message";

  const image = await upload(scope, "navigation.png");

  await client.mutation(api.chat.send, {
    ...scope,
    requestId,
    body: "Lead only",
  });

  await client.mutation(api.chat.send, {
    ...scope,
    agentId: peer,
    requestId,
    body: "Peer only",
  });

  const initial = {
    ...target,
    requestId,
    body: "Review navigation",
    images: [image],
  };

  const message = await client.mutation(api.chat.send, initial);

  expect(await client.mutation(api.chat.send, initial)).toBe(message);

  await expect(
    client.mutation(api.chat.send, { ...initial, agentId: other.lead._id }),
  ).rejects.toThrow("not found");

  await expect(
    client.query(api.chat.history, { ...scope, agentId: other.lead._id }),
  ).rejects.toThrow("not found");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const worker = await take(agentId, true);

  expect(worker.job.chat.map((row) => row.body)).toEqual([initial.body]);
  expect(worker.job.chat[0]?.images?.[0]?.storageId).toBe(image.storageId);

  const routed = conversation(
    client,
    worker.job,
    worker.actor,
    new Transcript(client, worker.actor),
  );

  expect(routed.attachments[0]?.url).toBeTruthy();
  expect(routed.prompt).not.toContain("Lead only");
  expect(routed.prompt).not.toContain("Peer only");

  const threadId = await client.mutation(api.threads.start, {
    actor: worker.actor,
    threadId: null,
    instruction: "Review navigation",
    requestId: "review",
  });

  await client.mutation(api.chat.deliver, {
    actor: worker.actor,
    requestId: "ack",
    body: "Reviewing navigation.",
    final: true,
  });

  await client.mutation(api.runner.finish, { actor: worker.actor });

  const kickoff = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor: kickoff.actor,
    bots: [],
    tasks: ["Check headings"],
  });

  await client.mutation(api.runner.finish, { actor: kickoff.actor });

  const work = await take(agentId);

  expect(work.job.thread?.id).toBe(threadId);
  expect(work.job.chat).toEqual([]);

  const neighbor = await take(peer, true);

  expect(neighbor.job.chat.map((row) => row.body)).toEqual(["Peer only"]);
  expect(neighbor.job.threads).toEqual([]);

  await expect(
    client.mutation(api.threads.change, {
      actor: neighbor.actor,
      action: { kind: "stop", threadId },
    }),
  ).rejects.toThrow("not found");

  await expect(
    client.mutation(api.threads.start, {
      actor: neighbor.actor,
      threadId,
      requestId: "redirect",
      instruction: "Stop review",
    }),
  ).rejects.toThrow("not found");

  await client.mutation(api.chat.send, {
    ...target,
    requestId: "redirect",
    body: "Focus on mobile",
  });

  const correction = await take(agentId, true);

  expect(correction.job.chat.map((row) => row.body)).toEqual([
    initial.body,
    "Reviewing navigation.",
    "Focus on mobile",
  ]);

  const replacement = await client.mutation(api.threads.start, {
    actor: correction.actor,
    threadId,
    instruction: "Review mobile navigation",
    requestId: "replace",
  });

  await expect(
    client.query(api.runner.permission, { actor: work.actor }),
  ).rejects.toThrow("cancelled");

  const redirected = await take(agentId);

  expect(redirected.job.parent?.id).toBe(threadId);
  expect(redirected.job.thread?.id).toBe(replacement);

  const leadChat = await take(lead._id, true);

  expect(leadChat.job.chat.map((row) => row.body)).toEqual(["Lead only"]);
  expect(leadChat.job.threads).toEqual([]);

  const history = await client.query(api.chat.history, target);

  expect(history.map((row) => row.body)).toEqual([
    "Focus on mobile",
    "Reviewing navigation.",
    initial.body,
  ]);

  const activity = await client.query(api.transcript.read, target);

  expect(activity.find((row) => row.kind === "sent")?.body).toBe(
    "Reviewing navigation.",
  );

  expect(
    activity.find((row) => row.kind === "operator")?.images?.[0]?.storageId,
  ).toBe(image.storageId);

  await client.mutation(api.projects.save, {
    ...target,
    profile: { ...profile("Nova"), enabled: false },
  });

  await expect(
    client.mutation(api.chat.deliver, {
      actor: correction.actor,
      requestId: "late",
      body: "Late reply",
      final: true,
    }),
  ).rejects.toThrow("cancelled");

  await expect(
    client.mutation(api.chat.send, {
      ...target,
      requestId: "off",
      body: "Anyone there?",
    }),
  ).rejects.toThrow("disabled");

  await expect(client.mutation(api.chat.retry, target)).rejects.toThrow(
    "disabled",
  );

  await clearProject(scope, "delete");
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("worker posts and replies upload workspace screenshots but reject escapes and disguised text", async () => {
  const { scope, finch, read } = await launch("Screenshots");

  const { actor, job } = await take(finch._id);

  const directory = await workspace(root, job.project.directory);

  const signal = new AbortController().signal;
  const { tools } = swarmTools(client, job, actor, directory, signal);
  const call = { toolCallId: "screenshot", messages: [], context: {} };
  const escape = join(directory, "..", "escape.png");

  await Promise.all([
    writeFile(join(directory, "screen.png"), png),
    writeFile(escape, png),
    writeFile(join(directory, "fake.png"), "plain text"),
    symlink(escape, join(directory, "linked.png")),
  ]);

  const publish = (file: string) =>
    tools.post.execute(
      { body: "release preview", diagram: null, images: [file] },
      { ...call, toolCallId: file },
    );

  await expect(publish("../escape.png")).rejects.toThrow(
    "inside the workspace",
  );

  await expect(publish("linked.png")).rejects.toThrow("inside the workspace");

  await expect(publish("fake.png")).rejects.toThrow("Only PNG");

  await publish("screen.png");

  const [post] = await client.query(api.feed.view, scope);

  if (!post) throw new Error("Missing screenshot post");

  expect(post.author).toBe(finch._id);

  await tools.reply.execute(
    {
      postId: post._id,
      body: "alternate preview",
      images: ["screen.png"],
      status: null,
    },
    call,
  );

  const saved = await read(post._id);

  const attachments = [saved.images?.[0], saved.comments[0]?.images?.[0]];

  await Promise.all(
    attachments.map(async (image) => {
      if (!image) throw new Error("Missing uploaded screenshot");

      const [loaded] = await loadImages([image], runtime.url, signal);

      expect(loaded?.name).toBe("screen.png");
      expect(loaded?.data).toEqual(png);
    }),
  );

  const actions = await client.query(api.algorithm.activity.list, {
    ...scope,
    agentId: finch._id,
  });

  expect(actions.map((row) => [row.kind, row.hasImages])).toEqual([
    ["reply", true],
    ["post", true],
  ]);

  await clearProject(scope, "delete");
});

async function upload(
  scope: { token: string; projectId: Id<"projects"> },
  name: string,
  type = "image/png",
) {
  const url = await client.mutation(api.media.files.uploadUrl, scope);

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": type },
    body: type === "image/png" ? png : "not an image",
  });

  const data: unknown = await response.json();

  if (
    !response.ok ||
    !data ||
    typeof data !== "object" ||
    !("storageId" in data) ||
    !storageId(data.storageId)
  )
    throw new Error("Image upload failed.");

  return { storageId: data.storageId, name };
}

test("operator images reach posts, replies, chat and agent turns, then reset removes the files", async () => {
  const { scope, lead } = await project("Images");

  const invalid = await upload(scope, "text.png", "text/plain");

  await expect(
    client.mutation(api.feed.submit, {
      actor: scope,
      requestId: "bad",
      body: "",
      images: [invalid],
    }),
  ).rejects.toThrow("PNG");

  const photo = await upload(scope, " post.png ");

  const postId = await client.mutation(api.feed.submit, {
    actor: scope,
    requestId: "post",
    body: "",
    images: [photo, photo],
  });

  const reply = await upload(scope, "reply.png");

  await client.mutation(api.feed.respond, {
    actor: scope,
    requestId: "reply",
    postId,
    action: "reply",
    body: "",
    images: [reply],
  });

  const post = (
    await client.query(api.timeline.list, {
      ...scope,
      paginationOpts: { cursor: null, numItems: 1 },
    })
  ).page[0];

  expect(post?.images).toHaveLength(1);

  expect(post?.images?.[0]).toMatchObject({
    name: "post.png",
    contentType: "image/png",
  });

  const [view] = await client.query(api.feed.view, scope);

  expect(view?.images?.[0]?.url).toBeTruthy();
  expect(view?.comments[0]?.images?.[0]?.storageId).toBe(reply.storageId);

  const earlier = await client.query(api.feed.replies, {
    ...scope,
    postId,
    before: Number.MAX_SAFE_INTEGER,
  });

  expect(earlier[0]?.images?.[0]?.url).toBeTruthy();

  const message = await upload(scope, "design.png");

  await client.mutation(api.chat.send, {
    ...scope,
    body: "",
    images: [message],
    requestId: "photo",
  });

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { job } = await take(lead._id, true);

  const history = await client.query(api.chat.history, scope);

  const entries = await client.query(api.transcript.read, {
    ...scope,
    agentId: lead._id,
  });

  expect(
    entries.find((entry) => entry.kind === "operator")?.images?.[0]?.url,
  ).toBeTruthy();

  expect(history[0]?.images?.[0]?.url).toBeTruthy();

  const images = [
    post?.images?.[0],
    post?.comments[0]?.images?.[0],
    job.chat[0]?.images?.[0],
  ].filter((image) => image !== undefined);

  expect(images.map((image) => image.storageId)).toEqual([
    photo.storageId,
    reply.storageId,
    message.storageId,
  ]);

  const signal = new AbortController().signal;

  const loaded = await loadImages(images, runtime.url, signal);

  expect(loaded.map((image) => image.base64)).toEqual(
    images.map(() => png.toString("base64")),
  );

  await expect(
    loadImages(images, "http://localhost:1", signal),
  ).rejects.toThrow("Invalid Convex");

  await clearProject(scope, "reset");

  const statuses = await Promise.all(
    images.map(async ({ url }) => (await fetch(url)).status),
  );

  expect(statuses).toEqual([404, 404, 404]);
});

test("likes are per actor, replies are public, and private coordination and repeated filler stay off the feed", async () => {
  const { lead, scope } = await project("Social");

  const other = await project("Elsewhere");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor,
    bots: [profile("Lark")],
    tasks: ["can someone check local search?"],
  });

  await client.mutation(api.runner.finish, { actor });

  const worker = (await client.query(api.projects.members, scope)).find(
    (bot) => !bot.lead,
  );

  if (!worker) throw new Error("Missing worker");

  const work = await take(worker._id);

  const { tools, scroll } = swarmTools(
    client,
    work.job,
    work.actor,
    root,
    new AbortController().signal,
  );

  const [post] = await client.query(api.feed.view, {
    ...scope,
    agentId: worker._id,
  });

  if (!post) throw new Error("Missing post");

  const postId = post._id;
  const call = { toolCallId: "one", messages: [], context: {} };
  const input = { actor: scope, postId, liked: true };

  await Promise.all([
    client.mutation(api.feed.like, input),
    competitor.mutation(api.feed.like, input),
    tools.like.execute({ postId, commentId: null, liked: true }, call),
  ]);

  expect((await scroll())[0]).toMatchObject({ likes: 2, liked: true });

  await expect(
    client.mutation(api.feed.like, { ...input, actor: other.scope }),
  ).rejects.toThrow("not found");

  await expect(
    tools.reply.execute(
      {
        postId,
        status: null,
        body: "i'm checking for claimable work",
        images: null,
      },
      { ...call, toolCallId: "private-reply" },
    ),
  ).rejects.toThrow("private");

  await tools.reply.execute(
    {
      postId,
      status: null,
      body: "found a double write in the form",
      images: null,
    },
    { ...call, toolCallId: "public-reply" },
  );

  await expect(
    tools.reply.execute(
      {
        postId,
        status: null,
        body: "Found a double write in the form",
        images: null,
      },
      { ...call, toolCallId: "duplicate" },
    ),
  ).rejects.toThrow("Already answered");

  await tools.like.execute({ postId, commentId: null, liked: false }, call);

  const [saved] = await client.query(api.feed.view, scope);

  expect(saved?.likes).toEqual([null]);

  expect(saved?.comments.map((row) => row.body)).toEqual([
    "found a double write in the form",
  ]);

  expect(saved?.reader).toBe(worker._id);

  const update = {
    body: "the index only reads the changed notes now",
    diagram: ["changed notes", "index"],
    images: null,
  };

  await tools.post.execute(update, { ...call, toolCallId: "post" });

  await expect(
    tools.post.execute(update, { ...call, toolCallId: "repeat" }),
  ).rejects.toThrow("Already posted");

  await expect(
    tools.post.execute(
      { ...update, body: "argh empty folder" },
      { ...call, toolCallId: "empty-folder" },
    ),
  ).rejects.toThrow("private");

  await expect(
    tools.post.execute(
      { ...update, body: `it works ${String.fromCodePoint(127881)}` },
      { ...call, toolCallId: "emoji-post" },
    ),
  ).rejects.toThrow("emoji");

  expect((await client.query(api.feed.view, scope))[0]?.diagram).toEqual(
    update.diagram,
  );

  await Promise.all(
    ["checking the feed", "no open tasks", "taking this task"].map(
      async (chatter, index) => {
        await expect(
          tools.post.execute(
            { ...update, body: chatter, diagram: null },
            { ...call, toolCallId: `chatter-post-${index}` },
          ),
        ).rejects.toThrow("private");

        await expect(
          tools.reply.execute(
            { postId, status: null, body: chatter, images: null },
            { ...call, toolCallId: `chatter-reply-${index}` },
          ),
        ).rejects.toThrow("private");
      },
    ),
  );

  await tools.post.execute(
    { body: "taking 240 ms on mobile", diagram: null, images: null },
    { ...call, toolCallId: "mobile" },
  );

  await tools.post.execute(
    { body: "checking the offline cache", diagram: null, images: null },
    { ...call, toolCallId: "cache" },
  );

  await client.mutation(api.runner.finish, { actor: work.actor });

  const operatorPost = await client.mutation(api.feed.submit, {
    actor: scope,
    body: "can someone check why mobile search lags?",
    requestId: "operator-default-open",
  });

  expect((await client.query(api.feed.view, scope))[0]).toMatchObject({
    _id: operatorPost,
    state: "open",
  });

  const next = await take(worker._id);

  const seen = await client.mutation(api.feed.doomscroll, {
    actor: next.actor,
  });

  expect(seen.find((item) => item._id === operatorPost)).toMatchObject({
    state: "open",
    reader: worker._id,
  });

  await client.mutation(api.feed.respond, {
    actor: next.actor,
    postId: operatorPost,
    action: "claim",
    body: "checking mobile search latency",
    requestId: "claim-operator-post",
  });

  expect((await client.query(api.feed.view, scope))[0]).toMatchObject({
    _id: operatorPost,
    state: "claimed",
    owner: worker._id,
  });

  await client.mutation(api.projects.setRunning, { ...scope, running: false });
});

test("operator configuration stays usable without a model and rejects an unavailable connection", async () => {
  const { scope, lead } = await project("Setup");

  const empty = { entries: [], bindings: [] };

  const id = crypto.randomUUID();

  try {
    await configure(empty);

    expect((await catalog()).models).toEqual([]);

    expect((await catalog()).harness).toBeNull();

    await expect(
      client.mutation(api.projects.setRunning, { ...scope, running: true }),
    ).rejects.toThrow("Connect a provider");

    await expect(
      client.mutation(api.chat.send, {
        ...scope,
        body: "Hello",
        requestId: "disabled",
      }),
    ).rejects.toThrow("Connect a provider");

    await configure({
      ...source,
      bindings: [
        {
          kind: "model",
          name: "Local",
          url: "http://127.0.0.1:11434/v1",
          ready: false,
          variable: "LOCAL_KEY",
        },
      ],
    });

    expect((await catalog()).models).toEqual([]);

    await client.mutation(api.providers.register, {
      token: host,
      id,
      label: "Provider",
      provider: "openrouter",
      models: [{ slug: "fast", label: "Fast", efforts: [] }],
    });

    const choice = {
      model: "openrouter/fast",
      reasoning: "provider-default" as const,
    };

    await client.mutation(api.harness.save, {
      token,
      harness: { agent: choice, orchestrator: choice, rotate: true },
    });

    await expect(
      client.mutation(api.projects.save, {
        ...scope,
        agentId: lead._id,
        profile: { ...lead.profile, model: null, reasoning: "high" },
      }),
    ).rejects.toThrow("supported reasoning level");

    await client.mutation(api.projects.save, {
      ...scope,
      agentId: lead._id,
      profile: { ...lead.profile, model: null },
    });

    await client.mutation(api.projects.setRunning, { ...scope, running: true });

    expect((await take(lead._id)).job.selection.model).toBe(choice.model);

    await client.mutation(api.projects.setRunning, {
      ...scope,
      running: false,
    });

    await client.mutation(api.providers.update, {
      token: host,
      id,
      change: { kind: "remove" },
    });

    expect((await catalog()).harness).toBeNull();

    await expect(
      client.mutation(api.projects.setRunning, { ...scope, running: true }),
    ).rejects.toThrow("Connect a provider");
  } finally {
    await configure(source);

    const choice = { model, reasoning: "provider-default" as const };

    await client.mutation(api.harness.save, {
      token,
      harness: { agent: choice, orchestrator: choice, rotate: true },
    });
  }
});

async function clearProject(
  scope: { token: string; projectId: Id<"projects"> },
  action: "reset" | "delete",
) {
  const { projectId } = scope;
  const requestId = crypto.randomUUID();

  await client.mutation(api.cleanup.request, { ...scope, requestId, action });

  const complete = Promise.withResolvers<void>();

  const unsubscribe = client.onUpdate(
    api.projects.list,
    { token },
    ({ projects }) => {
      const row = projects.find((item) => item._id === projectId);

      if (
        action === "delete"
          ? !row
          : row?.lastCleanup === requestId && !row.cleanup
      )
        complete.resolve();
    },
    complete.reject,
  );

  await complete.promise.finally(unsubscribe);

  await client.mutation(api.cleanup.request, { ...scope, requestId, action });
}

test("reset stops active work and clears only this project; deletion leaves its directory untouched", async () => {
  const { scope, lead } = await project("Clear");

  const other = await project("Keep");

  const send = (target: typeof scope) =>
    client.mutation(api.chat.send, {
      ...target,
      body: "Keep track of this",
      requestId: crypto.randomUUID(),
    });

  await send(scope);

  await send(other.scope);

  const { projectId } = scope;

  const file = join(
    await workspace(
      root,
      (await client.query(api.projects.list, { token })).projects.find(
        (row) => row._id === projectId,
      )?.directory ?? "",
    ),
    "keep.txt",
  );

  await writeFile(file, "safe");

  await client.mutation(api.projects.setRunning, { ...scope, running: true });

  const { actor } = await take(lead._id);

  await client.mutation(api.orchestrator.launch, {
    actor,
    bots: [profile("Kiwi")],
    tasks: ["Review logging"],
  });

  const chat = await take(lead._id, true);

  await client.mutation(api.threads.change, {
    actor: chat.actor,
    action: {
      kind: "start",
      threadId: null,
      instruction: "Test logging",
      requestId: "initial",
    },
  });

  await clearProject(scope, "reset");

  await expect(client.mutation(api.feed.doomscroll, { actor })).rejects.toThrow(
    "cancelled",
  );

  await expect(
    client.mutation(api.chat.deliver, {
      actor: chat.actor,
      body: "late",
      final: true,
      requestId: "late",
    }),
  ).rejects.toThrow("cancelled");

  expect(await client.query(api.feed.view, scope)).toEqual([]);

  expect(await client.query(api.chat.history, scope)).toEqual([]);

  expect(
    await client.query(api.transcript.read, { ...scope, agentId: lead._id }),
  ).toEqual([]);

  expect(
    (await client.query(api.projects.members, scope)).map(
      (item) => item.profile.name,
    ),
  ).toEqual(["Atlas", "Kiwi"]);

  await clearProject(scope, "delete");

  expect(await client.query(api.projects.members, scope)).toEqual([]);

  expect((await client.query(api.chat.history, other.scope))[0]?.body).toBe(
    "Keep track of this",
  );

  expect(await readFile(file, "utf8")).toBe("safe");
});
