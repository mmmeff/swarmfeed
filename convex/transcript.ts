import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { chunkSize, entry, part, windowSize } from "../shared/transcript.ts";
import { imageView } from "../shared/media.ts";
import { workLabel } from "../shared/activity.ts";
import { backstage } from "../shared/social.ts";
import { limits, turn } from "../shared/swarm.ts";
import type { Doc } from "./_generated/dataModel.js";
import { mutation, query } from "./_generated/server.js";
import type { QueryCtx } from "./_generated/server.js";
import { authenticate, roster } from "./access.ts";
import { host, operator } from "./env.ts";
import { indexFields, lastEntry, writeEntry } from "./conversation/journal.ts";
import { withImages } from "./media/files.ts";

const scope = v.object({
  token: v.string(),
  projectId: v.id("projects"),
  agentId: v.id("agents"),
});

async function authorize(ctx: QueryCtx, args: Infer<typeof scope>) {
  operator(args.token);

  const agent = await ctx.db.get("agents", args.agentId);

  if (!agent || agent.projectId !== args.projectId)
    throw new ConvexError("Bot not found in this project.");

  return agent;
}

function visible(row: Doc<"transcript">, agent: Doc<"agents">) {
  const { _id, _creationTime, searchable: _searchable, ...item } = row;

  const runId = item.runId ?? _id;

  if (
    item.state === "running" &&
    runId !== agent.run?.streamId &&
    runId !== agent.dialog?.streamId
  )
    item.state = "cancelled";

  if (
    item.kind === "tool" &&
    /^(?:mcp__swarm__)?(?:comment|doomscroll|start_thread|stop_thread|launch_swarm|manage_bot|send_message|like|dislike|react|reply|post)$/u.test(
      item.name ?? "",
    )
  ) {
    item.name = workLabel(item.name ?? "");

    delete item.input;

    item.body = "";
  } else if (
    item.kind !== "operator" &&
    item.kind !== "sent" &&
    item.kind !== "tool" &&
    backstage(item.body)
  ) {
    item.body =
      item.kind === "error" ? "Work interrupted." : "Reviewing progress";
  }

  return item;
}

export const publish = mutation({
  args: { actor: turn, update: part },
  returns: v.null(),
  handler: async (ctx, { actor, update }) => {
    const { agent, run } = await authenticate(ctx, actor, "stream");

    const runId = run.streamId;

    if (
      !runId ||
      !update.key ||
      update.key.length > 128 ||
      update.body.length > chunkSize ||
      (update.input?.length ?? 0) > chunkSize ||
      (update.name?.length ?? 0) > 256 ||
      !Number.isSafeInteger(update.revision) ||
      update.revision < 1
    )
      throw new ConvexError("Invalid transcript update.");

    const existing = await ctx.db
      .query("transcript")
      .withIndex("by_run_part", (q) =>
        q.eq("runId", runId).eq("key", update.key),
      )
      .unique();

    if (existing) {
      if (existing.revision >= update.revision) return null;

      if (existing.kind !== update.kind || existing.state !== "running")
        throw new ConvexError("Message already closed.");

      await ctx.db.patch("transcript", existing._id, {
        ...update,
        ...indexFields(update),
        updated: Date.now(),
      });
    } else await writeEntry(ctx, agent, { ...update, runId });

    const now = Date.now();
    const renew = run.until - now <= limits.idleMs;
    const until = renew ? now + limits.idleMs + limits.leaseGraceMs : run.until;

    if (agent.run?.streamId === runId) {
      const activity =
        update.kind !== "tool"
          ? agent.run.activity
          : update.state === "running"
            ? workLabel(update.name ?? "", update.input)
            : "Reviewing results";

      if (renew || agent.run.activity !== activity)
        await ctx.db.patch("agents", agent._id, {
          run: { ...agent.run, until, ...(activity ? { activity } : {}) },
        });
    } else if (renew && agent.dialog?.streamId === runId)
      await ctx.db.patch("agents", agent._id, {
        dialog: { ...agent.dialog, until },
      });

    return null;
  },
});

export const head = query({
  args: scope.fields,
  returns: v.object({ latest: v.number(), status: v.string() }),
  handler: async (ctx, args) => {
    const agent = await authorize(ctx, args);

    const last = await lastEntry(ctx, agent._id);

    const latest = last?.number ?? 0;

    if (!agent.profile.enabled) return { latest, status: "Disabled" };

    const runId = agent.dialog?.streamId ?? agent.run?.streamId;

    if (!runId) {
      if (agent.inbox === "queued" || agent.status === "queued")
        return { latest, status: "Queued" };

      if (agent.inbox === "error" || agent.status === "error")
        return { latest, status: "Stopped on error" };

      return { latest, status: "Idle" };
    }

    const active = await ctx.db
      .query("transcript")
      .withIndex("by_run_state", (q) =>
        q.eq("runId", runId).eq("state", "running"),
      )
      .order("desc")
      .first();

    const status =
      active?.kind === "tool"
        ? workLabel(active.name ?? "", active.input)
        : active?.kind === "assistant"
          ? "Writing"
          : active?.kind === "reasoning"
            ? "Thinking"
            : last?.kind === "status" && last.runId === runId
              ? visible(last, agent).body.slice(0, 80)
              : "Working";

    return { latest, status };
  },
});

export const read = query({
  args: { ...scope.fields, through: v.optional(v.number()) },
  returns: v.array(
    v.object({
      ...entry.fields,
      images: v.optional(v.array(imageView)),
      pending: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const agent = await authorize(ctx, args);

    const page = await ctx.db
      .query("transcript")
      .withIndex("by_agent_number", (q) =>
        q
          .eq("agentId", agent._id)
          .lte("number", args.through ?? Number.MAX_SAFE_INTEGER),
      )
      .order("desc")
      .take(windowSize);

    return Promise.all(
      page.toReversed().map(async (row) => {
        const item = visible(row, agent);

        const pending =
          item.kind === "operator" &&
          item.messageId &&
          !agent.dialog?.messages.includes(item.messageId)
            ? Boolean((await ctx.db.get("messages", item.messageId))?.pending)
            : false;

        return withImages(ctx, Object.assign(item, { pending }));
      }),
    );
  },
});

export const find = query({
  args: {
    ...scope.fields,
    term: v.string(),
    kind: v.optional(
      v.union(
        v.literal("start"),
        v.literal("error"),
        v.literal("tool"),
        v.literal("operator"),
      ),
    ),
    cursor: v.union(v.null(), v.string()),
  },
  returns: v.object({
    results: v.array(
      v.object({
        number: v.number(),
        kind: entry.fields.kind,
        at: v.number(),
        state: entry.fields.state,
        excerpt: v.string(),
      }),
    ),
    next: v.union(v.null(), v.string()),
    problem: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const agent = await authorize(ctx, args);

    const term = args.term.trim();
    const words = term.match(/[\p{L}\p{N}]+/gu) ?? [];

    if (
      term.length > 128 ||
      words.length > 16 ||
      words.some((word) => new TextEncoder().encode(word).length > 32)
    )
      return { results: [], next: null, problem: "Try a shorter search." };

    if (term && !words.length)
      return { results: [], next: null, problem: "Enter a word or number." };

    const records = ctx.db.query("transcript");

    const matches = term
      ? records.withSearchIndex("body_search", (q) => {
          const scoped = q
            .search("searchable", term)
            .eq("agentId", agent._id)
            .eq("projectId", agent.projectId);

          if (args.kind === "error") return scoped.eq("state", "failed");

          return args.kind ? scoped.eq("kind", args.kind) : scoped;
        })
      : args.kind === "error"
        ? records
            .withIndex("by_agent_state", (q) =>
              q.eq("agentId", agent._id).eq("state", "failed"),
            )
            .order("desc")
        : records
            .withIndex("by_agent_kind", (q) =>
              q.eq("agentId", agent._id).eq("kind", args.kind ?? "start"),
            )
            .order("desc");

    const results =
      args.kind === "error"
        ? matches.filter((q) => q.neq(q.field("kind"), "start"))
        : matches;

    const page = await results.paginate({ cursor: args.cursor, numItems: 16 });

    return {
      results: page.page.map((row) => {
        const item = visible(row, agent);
        const { number, kind, at, state } = item;
        const source = indexFields(item).searchable;

        const position = term
          ? source.toLowerCase().indexOf(term.toLowerCase())
          : 0;

        const start = Math.max(0, position - 40);

        return {
          number,
          kind,
          at,
          state,
          excerpt: (start ? "…" : "") + source.slice(start, start + 140),
        };
      }),
      next: page.isDone ? null : page.continueCursor,
    };
  },
});

export const importMessages = mutation({
  args: { token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { token }) => {
    host(token);

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_logged", (q) => q.eq("logged", undefined))
      .take(32);

    const projects = new Set(messages.map((row) => row.projectId));

    await Promise.all(
      Array.from(projects, async (projectId) => {
        const agents = await roster(ctx, projectId);

        const conversations = new Map<Doc<"agents">, Doc<"messages">[]>();

        for (const row of messages) {
          if (row.projectId !== projectId) continue;

          const recipient = agents.find((bot) =>
            row.agentId ? row.agentId === bot._id : bot.lead,
          );

          if (!recipient)
            throw new ConvexError("Missing bot for chat history.");

          const history = conversations.get(recipient);

          if (history) history.push(row);
          else conversations.set(recipient, [row]);
        }

        await Promise.all(
          Array.from(conversations, async ([agent, history]) => {
            const last = await lastEntry(ctx, agent._id);

            await Promise.all(
              history.map(async (row, index) => {
                await writeEntry(
                  ctx,
                  agent,
                  {
                    kind: row.fromLead ? "assistant" : "operator",
                    body: row.body,
                    ...(row.images ? { images: row.images } : {}),
                    state: "done",
                    at: row._creationTime,
                    messageId: row._id,
                  },
                  (last?.number ?? 0) + index + 1,
                );

                await ctx.db.patch("messages", row._id, { logged: true });
              }),
            );
          }),
        );
      }),
    );

    return messages.length === 32;
  },
});
