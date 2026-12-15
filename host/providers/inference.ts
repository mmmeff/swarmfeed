import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ConvexClient } from "convex/browser";
import type { Infer } from "convex/values";
import type { provider } from "../../shared/providers.ts";
import { canSearch, runTurn } from "../harness.ts";
import type { TurnContext } from "../harness.ts";
import { metadataExtractor } from "../usage.ts";
import { claudeTurn } from "./claude.ts";
import { accessToken } from "./codex.ts";
import { endpoints } from "./discovery.ts";
import { rotate } from "./limits.ts";
import { load } from "./store.ts";

export async function runConnected(
  client: ConvexClient,
  token: string,
  kind: Infer<typeof provider>,
  candidates: string[],
  model: string,
  context: TurnContext,
  prompt: string,
  signal: AbortSignal,
) {
  let journal = "";

  const turn = {
    ...context,
    paceKey: kind,
    record(value: unknown) {
      journal = `${journal}\n${JSON.stringify(value)}`.slice(-48_000);
    },
  };

  return rotate(client, token, candidates, async (id) => {
    signal.throwIfAborted();

    const account = await load(id);

    if (account.type !== kind) throw new Error("Connection mismatch.");

    if (id !== candidates[0]) {
      turn.stream.interrupt();

      turn.stream.note(
        "status",
        "Usage limit reached. Continuing on another subscription.",
      );
    }

    const input = journal
      ? `${prompt}\nContinue this same turn after a subscription limit. The following calls have already executed. Never repeat completed changes; check current feed state before acting.\n${journal}`
      : prompt;

    if (account.type === "anthropic")
      return claudeTurn(id, model, turn, input, signal);

    if (account.type === "openai-codex") {
      const apiKey = await accessToken(id);

      turn.stream.protect(apiKey);

      const openai = createOpenAI({
        apiKey,
        baseURL: "https://api.openai.com/v1",
      });

      return runTurn(
        { ...turn, model: openai.responses(model), codex: true },
        input,
        signal,
      );
    }

    turn.stream.protect(account.key);

    const service = createOpenAICompatible({
      name: kind,
      apiKey: account.key,
      includeUsage: true,
      metadataExtractor,
      baseURL: endpoints[account.type],
      transformRequestBody(body) {
        const tools: unknown = body["tools"];

        if (kind === "openrouter" && canSearch(turn) && Array.isArray(tools))
          tools.push({ type: "openrouter:web_search" });

        return body;
      },
    });

    return runTurn({ ...turn, model: service.chatModel(model) }, input, signal);
  });
}
