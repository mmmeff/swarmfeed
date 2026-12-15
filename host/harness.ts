import { createMCPClient } from "@ai-sdk/mcp";
import type { MCPClient } from "@ai-sdk/mcp";
import { openai } from "@ai-sdk/openai";
import { isStepCount, streamText, wrapLanguageModel } from "ai";
import type { TextStreamPart, ToolSet } from "ai";
import type { Infer } from "convex/values";
import type { pricing, reasoning } from "../shared/providers.ts";
import { limits } from "../shared/swarm.ts";
import { describeFailure, recordPart } from "./model-stream.ts";
import { withBackoff } from "./providers/retry.ts";
import type { Transcript } from "./transcript.ts";
import type { LoadedImage } from "./media.ts";
import { stepUsage } from "./usage.ts";
import type { Usage } from "./usage.ts";

export interface TurnContext {
  paceKey?: string;
  stream: Transcript;
  reasoning: Infer<typeof reasoning>;
  pricing?: Infer<typeof pricing>;
  addUsage?: (usage: Usage) => void;
  images?: LoadedImage[];
  record?: (value: unknown) => void;
  instructions: string;
  tools: ToolSet;
  integrations?: readonly { name: string; url: string; token?: string }[];
  finished?: () => boolean;
  requireTool?: boolean;
}

export interface Harness extends TurnContext {
  model: Parameters<typeof wrapLanguageModel>[0]["model"];
  codex?: boolean;
}

export function canSearch({ requireTool, tools }: TurnContext) {
  return !requireTool && ("shell" in tools || "doomscroll" in tools);
}

async function firstOutput<Part extends { type: string }>(
  stream: ReadableStream<Part>,
  signal: AbortSignal,
  hold: (completion: Promise<unknown>) => void,
) {
  const prefix: Part[] = [];

  for await (const part of stream.values({ preventCancel: true })) {
    if (part.type === "ping" || part.type === "raw") continue;

    prefix.push(part);

    if (part.type !== "stream-start" && part.type !== "response-metadata")
      break;
  }

  const first = prefix.at(-1);

  if (first?.type === "error" && "error" in first) {
    await stream.cancel().catch((error: unknown) => {
      process.stderr.write(
        JSON.stringify({
          event: "model.stream.cancel_failed",
          error: error instanceof Error ? error.name : "Unknown error",
        }) + "\n",
      );
    });

    throw first.error;
  }

  let failure: unknown;

  const output = new TransformStream<Part, Part>({
    start(controller) {
      for (const part of prefix) controller.enqueue(part);
    },
    transform(part, controller) {
      if (part.type === "error" && "error" in part) failure = part.error;

      controller.enqueue(part);
    },
  });

  hold(
    stream.pipeTo(output.writable, { signal }).then(
      () => failure,
      (error: unknown) => failure ?? error,
    ),
  );

  return output.readable;
}

function retryingModel(harness: Harness, signal: AbortSignal) {
  return wrapLanguageModel({
    model: harness.model,
    middleware: {
      specificationVersion: "v4",
      wrapStream({ doStream, params, model }) {
        const abort = params.abortSignal ?? signal;

        return withBackoff(
          harness.stream,
          abort,
          async (hold) => {
            const result = await doStream();

            return {
              ...result,
              stream: await firstOutput(result.stream, abort, hold),
            };
          },
          () => !harness.finished?.(),
          harness.paceKey ?? model.provider,
        );
      },
    },
  });
}

export async function runTurn(
  harness: Harness,
  prompt: string,
  signal: AbortSignal,
) {
  const clients: MCPClient[] = [];
  const tools = { ...harness.tools };

  try {
    const connections = await Promise.allSettled(
      (harness.integrations ?? []).map(async ({ name, url, token }) => {
        const client = await createMCPClient({
          transport: {
            type: "http",
            url,
            ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
          },
          initializationOptions: { signal, timeout: 10_000 },
        });

        clients.push(client);

        for (const [key, tool] of Object.entries(await client.tools())) {
          const id = `${name}_${key}`;

          if (id in tools) throw new Error(`Duplicate tool: ${id}`);

          tools[id] = tool;
        }
      }),
    );

    for (const result of connections) {
      if (result.status === "rejected") throw result.reason;
    }

    if (harness.codex) {
      const namespace = {
        name: "swarm",
        description: "Project tools and coordination",
      };

      for (const [name, definition] of Object.entries(tools)) {
        tools[name] = {
          ...definition,
          providerOptions: { openai: { namespace } },
        };
      }

      if (canSearch(harness) && !("web_search" in tools))
        tools["web_search"] = openai.tools.webSearch();
    }

    const options = {
      reasoning: harness.reasoning,
      model: retryingModel(harness, signal),
      instructions: harness.instructions,
      tools,
      ...(harness.images?.length
        ? {
            messages: [
              {
                role: "user" as const,
                content: [
                  { type: "text" as const, text: prompt },
                  ...harness.images.map(({ data, mediaType }) => ({
                    type: "image" as const,
                    image: data,
                    mediaType,
                  })),
                ],
              },
            ],
          }
        : { prompt }),
      stopWhen: harness.finished ?? isStepCount(limits.workSteps),
      ...(harness.requireTool ? { toolChoice: "required" as const } : {}),
      abortSignal: signal,
      maxRetries: 0,
    };

    function feedback(error: unknown) {
      return harness.stream.scrub(describeFailure(error));
    }

    type Part = TextStreamPart<ToolSet>;

    const result = streamText({
      ...options,
      ...(harness.codex
        ? {
            providerOptions: {
              openai: { store: false, systemMessageMode: "developer" },
            },
          }
        : {}),
      experimental_transform: () =>
        new TransformStream<Part, Part>({
          transform(part, controller) {
            controller.enqueue(
              part.type === "tool-error"
                ? { ...part, error: feedback(part.error) }
                : part,
            );
          },
        }),
      onStepEnd: ({ usage, providerMetadata, model }) =>
        harness.addUsage?.(
          stepUsage(usage, providerMetadata, harness.pricing, model.modelId),
        ),
      onToolExecutionEnd: ({ toolCall, toolOutput }) =>
        harness.record?.({
          toolCall,
          toolOutput:
            toolOutput.type === "tool-error"
              ? { ...toolOutput, error: feedback(toolOutput.error) }
              : toolOutput,
        }),
      onError: () => {
        process.stderr.write(
          JSON.stringify({ event: "model.stream.error" }) + "\n",
        );
      },
    });

    for await (const part of result.stream) recordPart(harness.stream, part);

    const more =
      !harness.finished?.() &&
      ((await result.stoppedBy) === "stop-condition" ||
        (await result.finishReason) === "length");

    return { more, text: more ? "" : (await result.finalStep).text };
  } finally {
    await Promise.all(clients.map((client) => client.close()));
  }
}
