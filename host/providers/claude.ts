import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  createSdkMcpServer,
  query,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  McpServerConfig,
  Options,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { limits } from "../../shared/swarm.ts";
import { server } from "../env.ts";
import { canSearch } from "../harness.ts";
import type { TurnContext } from "../harness.ts";
import { describeFailure } from "../model-stream.ts";
import { amount, referencePricing, tokenCost } from "../usage.ts";
import { UsageLimit } from "./limits.ts";
import { withBackoff } from "./retry.ts";
import { accountPath } from "./store.ts";
import { ClaudeStream } from "./claude-stream.ts";

const execute = promisify(execFile);

async function options(id: string) {
  const profile = accountPath(id);
  const cwd = join(profile, "session");

  await mkdir(cwd, { recursive: true, mode: 0o700 });

  const { HOME, PATH, TMPDIR, USER, LANG } = server.env;

  const platform = `${process.platform}-${process.arch}`;

  const resolve = createRequire(
    import.meta.resolve("@anthropic-ai/claude-agent-sdk"),
  ).resolve;

  const pathToClaudeCodeExecutable = resolve(
    `@anthropic-ai/claude-agent-sdk-${platform}/claude`,
  );

  return {
    cwd,
    pathToClaudeCodeExecutable,
    env: { HOME, PATH, TMPDIR, USER, LANG, CLAUDE_CONFIG_DIR: profile },
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    permissionMode: "dontAsk",
  } satisfies Options;
}

export async function claudeAuth(
  id: string,
  action: "login" | "logout",
  signal: AbortSignal,
) {
  const { cwd, env, pathToClaudeCodeExecutable } = await options(id);

  await execute(
    pathToClaudeCodeExecutable,
    ["auth", action, ...(action === "login" ? ["--claudeai"] : [])],
    { cwd, env, signal, timeout: 240_000 },
  );
}

export async function claudeModels(id: string) {
  const config = await options(id);

  const { stdout } = await execute(
    config.pathToClaudeCodeExecutable,
    ["auth", "status"],
    { cwd: config.cwd, env: config.env, timeout: 10_000 },
  );

  z.object({ authMethod: z.literal("claude.ai") }).parse(JSON.parse(stdout));

  const channel = new TransformStream<SDKUserMessage, SDKUserMessage>();
  const session = query({ prompt: channel.readable, options: config });

  try {
    const models = await session.supportedModels();

    return models
      .filter((model) => model.value && model.value !== "default")
      .map((model) => ({
        slug: model.value,
        label: model.displayName,
        efforts:
          model.supportedEffortLevels ??
          (model.supportsEffort
            ? ["low" as const, "medium" as const, "high" as const]
            : []),
      }));
  } finally {
    await channel.writable.close();

    session.close();
  }
}

type ClaudeStep = Pick<SDKAssistantMessage["message"], "model" | "usage">;

function claudeUsage(
  result: SDKResultMessage | undefined,
  messages: Map<string, ClaudeStep>,
  model: string,
  pricing: TurnContext["pricing"],
) {
  const models = result && Object.values(result.modelUsage);
  const reported = amount(result?.total_cost_usd);
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  if (models?.length) {
    for (const usage of models) {
      inputTokens +=
        usage.inputTokens +
        usage.cacheReadInputTokens +
        usage.cacheCreationInputTokens;

      outputTokens += usage.outputTokens;

      costUsd += usage.costUSD;
    }
  } else {
    const steps = result
      ? [
          {
            usage: result.usage,
            model: messages.values().next().value?.model ?? model,
          },
        ]
      : messages.values();

    for (const step of steps) {
      const { usage } = step;
      const read = usage.cache_read_input_tokens ?? 0;
      const written = usage.cache_creation_input_tokens ?? 0;

      inputTokens += usage.input_tokens + written + read;

      outputTokens += usage.output_tokens;

      if (reported === undefined)
        costUsd += tokenCost(
          pricing ?? referencePricing(step.model) ?? referencePricing(model),
          {
            uncached: usage.input_tokens,
            output: usage.output_tokens,
            read,
            written,
          },
        );
    }
  }

  return {
    costUsd: reported ?? amount(costUsd) ?? 0,
    inputTokens: amount(inputTokens) ?? 0,
    outputTokens: amount(outputTokens) ?? 0,
  };
}

export async function claudeTurn(
  id: string,
  model: string,
  turn: TurnContext,
  prompt: string,
  signal: AbortSignal,
) {
  const config = await options(id);

  let toolStarted = false;

  function startTool() {
    toolStarted = true;
  }

  return withBackoff(
    turn.stream,
    signal,
    () => runClaude(config, model, turn, prompt, signal, startTool),
    () => !toolStarted,
  );
}

async function runClaude(
  config: Awaited<ReturnType<typeof options>>,
  model: string,
  turn: TurnContext,
  prompt: string,
  signal: AbortSignal,
  startTool: () => void,
) {
  const controller = new AbortController();
  const events = new ClaudeStream(turn.stream);
  const cancel = () => controller.abort();

  const tools = Object.entries(turn.tools).map(([name, definition]) => {
    const schema = definition.inputSchema;
    const run = definition.execute;

    if (!(schema instanceof z.ZodObject) || !run)
      throw new Error(`Unsupported Claude tool: ${name}`);

    return tool(
      name,
      typeof definition.description === "string"
        ? definition.description
        : name,
      schema.shape,
      async (input) => {
        startTool();

        try {
          const result: unknown = await run(input, {
            messages: [],
            toolCallId:
              name === "shell" ? events.shellId() : crypto.randomUUID(),
            abortSignal: signal,
            context: {},
          });

          const failed =
            name === "shell" &&
            typeof result === "object" &&
            result !== null &&
            "code" in result &&
            result.code !== 0;

          return {
            isError: failed,
            content: [
              { type: "text" as const, text: JSON.stringify(result ?? null) },
            ],
          };
        } catch (error) {
          process.stderr.write(
            JSON.stringify({ event: "claude.tool_failed", name }) + "\n",
          );

          signal.throwIfAborted();

          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: turn.stream.scrub(describeFailure(error)),
              },
            ],
          };
        }
      },
    );
  });

  const mcpServers: Record<string, McpServerConfig> = {
    swarm: createSdkMcpServer({ name: "swarm", tools }),
  };

  for (const integration of turn.integrations ?? []) {
    mcpServers[`external_${integration.name}`] = {
      type: "http",
      url: integration.url,
      ...(integration.token
        ? { headers: { Authorization: `Bearer ${integration.token}` } }
        : {}),
    };
  }

  const effort = turn.reasoning;

  if (effort === "none" || effort === "minimal")
    throw new Error("Unsupported Claude effort.");

  signal.throwIfAborted();

  async function* multimodal() {
    yield {
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          { type: "text", text: prompt },
          ...(turn.images ?? []).map(({ base64, mediaType }) => ({
            type: "image" as const,
            source: {
              type: "base64" as const,
              data: base64,
              media_type: mediaType,
            },
          })),
        ],
      },
    } satisfies SDKUserMessage;
  }

  const builtins = canSearch(turn) ? ["WebSearch"] : [];

  const session = query({
    prompt: turn.images?.length ? multimodal() : prompt,
    options: {
      ...config,
      includePartialMessages: true,
      ...(!turn.finished ? { maxTurns: limits.workSteps } : {}),
      model,
      abortController: controller,
      mcpServers,
      tools: builtins,
      allowedTools: [
        ...builtins,
        ...Object.keys(mcpServers).map((key) => `mcp__${key}__*`),
      ],
      systemPrompt: turn.instructions,
      ...(effort !== "provider-default" ? { effort } : {}),
    },
  });

  const messages = new Map<string, ClaudeStep>();
  let result: SDKResultMessage | undefined;

  signal.addEventListener("abort", cancel, { once: true });

  try {
    for await (const message of session) {
      if (message.type === "assistant") {
        const { id: messageId, model: servedModel, usage } = message.message;

        messages.set(messageId, { model: servedModel, usage });

        for (const block of message.message.content) {
          if (block.type === "tool_use" || block.type === "server_tool_use")
            startTool();

          if (block.type === "tool_use") turn.record?.(block);
        }

        if (message.error === "rate_limit") throw new UsageLimit(0);

        if (
          message.error === "overloaded" ||
          message.error === "server_error"
        ) {
          const reason =
            message.error === "overloaded"
              ? "Provider overloaded"
              : "Internal server error";

          const detail = message.message.content.find(
            (block) => block.type === "text",
          );

          throw new Error(detail ? `${reason}: ${detail.text}` : reason);
        }
      } else if (message.type === "result") result = message;

      if (message.type === "result" && message.subtype === "error_max_turns")
        return { more: true, text: "" };

      if (
        message.type === "stream_event" &&
        message.event.type === "content_block_start" &&
        (message.event.content_block.type === "tool_use" ||
          message.event.content_block.type === "server_tool_use")
      )
        startTool();

      if (
        message.type === "rate_limit_event" &&
        message.rate_limit_info.status === "rejected" &&
        !message.rate_limit_info.isUsingOverage
      ) {
        const reset = message.rate_limit_info.resetsAt;

        throw new UsageLimit(reset ? reset * 1000 : 0);
      }

      events.observe(message);

      if (
        message.type === "user" &&
        typeof message.message.content !== "string"
      ) {
        for (const block of message.message.content) {
          if (block.type === "tool_result") turn.record?.(block);
        }

        if (turn.finished?.()) return { more: false, text: "" };
      }

      if (message.type === "result") {
        if (message.subtype !== "success")
          throw new Error(
            message.errors.join("\n") || `Claude Code: ${message.subtype}`,
          );

        if (message.is_error)
          throw new Error(
            message.result || `Claude Code stopped: ${message.stop_reason}`,
          );

        return {
          more: message.stop_reason === "max_tokens",
          text: message.result,
        };
      }
    }

    throw new Error("Claude Code stopped without a result.");
  } finally {
    turn.addUsage?.(claudeUsage(result, messages, model, turn.pricing));

    signal.removeEventListener("abort", cancel);

    session.close();
  }
}
