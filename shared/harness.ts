import { v } from "convex/values";
import type { Infer } from "convex/values";
import { pricing, provider, reasoning } from "./providers.ts";

export const selection = v.object({ model: v.string(), reasoning });

export const defaults = v.object({
  orchestrator: selection,
  agent: selection,
  rotate: v.boolean(),
});

const modelOption = v.object({
  id: v.string(),
  provider: v.string(),
  ready: v.boolean(),
  connection: v.optional(provider),
  label: v.optional(v.string()),
  levels: v.optional(v.array(reasoning)),
  pricing: v.optional(pricing),
});

export const catalog = v.object({
  defaultModel: v.optional(v.string()),
  models: v.array(modelOption),
  skills: v.array(v.string()),
  integrations: v.array(v.string()),
  root: v.string(),
});

export const effectiveCatalog = v.object({
  ...catalog.fields,
  harness: v.union(defaults, v.null()),
});

export function resolveSelection(
  role: Infer<typeof selection>,
  profile: {
    model: string | null;
    reasoning?: Infer<typeof reasoning> | null | undefined;
  },
  models: Infer<typeof modelOption>[],
) {
  const model = profile.model ?? role.model;
  const choice = models.find((item) => item.id === model);

  const inherited =
    choice?.levels && !choice.levels.includes(role.reasoning)
      ? ("provider-default" as const)
      : role.reasoning;

  return { model, reasoning: profile.reasoning ?? inherited };
}

export function selectionProblem(
  model: Infer<typeof modelOption> | undefined,
  effort: Infer<typeof reasoning>,
) {
  if (!model) return "Choose a model available in provider settings.";

  if (
    effort !== "provider-default" &&
    model.levels &&
    !model.levels.includes(effort)
  )
    return "Choose a supported reasoning level.";

  return undefined;
}
