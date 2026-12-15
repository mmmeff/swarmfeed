import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import {
  defaults,
  resolveSelection,
  selectionProblem,
} from "../shared/harness.ts";
import { providers } from "../shared/providers.ts";
import type { catalog } from "../shared/harness.ts";
import type { Doc } from "./_generated/dataModel.js";
import { mutation } from "./_generated/server.js";
import type { QueryCtx } from "./_generated/server.js";
import { operator } from "./env.ts";
import { connections } from "./providers.ts";

export async function available(ctx: QueryCtx, current: Doc<"settings">) {
  const accounts = await connections(ctx);

  const models = new Map<string, Infer<typeof catalog>["models"][number]>();

  for (const account of accounts) {
    for (const item of account.models) {
      const id = `${account.provider}/${item.slug}`;
      const existing = models.get(id);

      if (existing) {
        if (!existing.pricing && item.pricing) existing.pricing = item.pricing;

        for (const effort of item.efforts) {
          if (existing.levels && !existing.levels.includes(effort))
            existing.levels.push(effort);
        }
      } else
        models.set(id, {
          id,
          provider: providers[account.provider],
          connection: account.provider,
          label: item.label,
          levels: [...item.efforts],
          ...(item.pricing ? { pricing: item.pricing } : {}),
          ready: true,
        });
    }
  }

  for (const model of current.catalog.models)
    if (model.ready && !models.has(model.id)) models.set(model.id, model);

  const choices = Array.from(models.values());

  const initial =
    choices.find((item) => item.id === current.preferred) ?? choices.at(0);

  const fallback = initial && {
    model: initial.id,
    reasoning: "provider-default" as const,
  };

  const saved = current.harness;

  const harness = saved
    ? [saved.orchestrator, saved.agent].every(
        (role) => !selectionProblem(models.get(role.model), role.reasoning),
      )
      ? saved
      : null
    : fallback
      ? { orchestrator: fallback, agent: fallback, rotate: true }
      : null;

  return {
    accounts,
    catalog: {
      root: current.catalog.root,
      skills: current.catalog.skills,
      integrations: current.catalog.integrations,
      models: choices,
      harness,
    },
  };
}

export function planTurn(
  agent: Doc<"agents">,
  { accounts, catalog: options }: Awaited<ReturnType<typeof available>>,
) {
  const { harness, models } = options;

  if (!harness)
    return {
      problem: "Connect a provider and choose available models in Harness.",
    };

  const role = agent.lead ? harness.orchestrator : harness.agent;
  const selected = resolveSelection(role, agent.profile, models);
  const model = models.find((item) => item.id === selected.model);
  const problem = selectionProblem(model, selected.reasoning);

  if (problem) return { problem };

  const candidates = [];

  if (model?.connection) {
    const rotate =
      harness.rotate &&
      (model.connection === "anthropic" || model.connection === "openai-codex");

    for (const account of accounts) {
      if (
        account.provider !== model.connection ||
        !account.models.some(
          (item) =>
            `${account.provider}/${item.slug}` === model.id &&
            (selected.reasoning === "provider-default" ||
              item.efforts.includes(selected.reasoning)),
        )
      )
        continue;

      if (
        account.limitedUntil === undefined ||
        (account.limitedUntil > 0 && account.limitedUntil <= Date.now())
      )
        candidates.push(account.id);

      if (!rotate) break;
    }
  }

  return { selected, model, candidates };
}

function addUsage(value: number, previous = 0) {
  return value >= 0 && Number.isFinite(previous + value)
    ? previous + value
    : previous;
}

export function accumulatedSpend(
  { spend }: Doc<"agents">,
  usage?: Omit<NonNullable<Doc<"agents">["spend"]>, "turns">,
) {
  if (!usage) return spend;

  return {
    costUsd: addUsage(usage.costUsd, spend?.costUsd),
    inputTokens: addUsage(usage.inputTokens, spend?.inputTokens),
    outputTokens: addUsage(usage.outputTokens, spend?.outputTokens),
    turns: (spend?.turns ?? 0) + 1,
  };
}

export function configured(
  options: Awaited<ReturnType<typeof available>>["catalog"],
) {
  if (!options.harness)
    throw new ConvexError(
      "Connect a provider and choose available models in Harness.",
    );

  return options.harness;
}

export function checkSelection(
  role: Infer<typeof defaults>["agent"],
  profile: Parameters<typeof resolveSelection>[1],
  models: Infer<typeof catalog>["models"],
) {
  const selection = resolveSelection(role, profile, models);
  const model = models.find((entry) => entry.id === selection.model);

  const problem = selectionProblem(model, selection.reasoning);

  if (problem) throw new ConvexError(problem);
}

export const save = mutation({
  args: { token: v.string(), harness: defaults },
  returns: v.null(),
  handler: async (ctx, { token, harness }) => {
    operator(token);

    const settings = await ctx.db.query("settings").unique();

    if (!settings) throw new ConvexError("Start the host first.");

    const { catalog: options } = await available(ctx, settings);

    for (const role of [harness.orchestrator, harness.agent])
      checkSelection(role, role, options.models);

    await ctx.db.patch("settings", settings._id, {
      harness,
      preferred: undefined,
    });

    return null;
  },
});
