import { v } from "convex/values";

export const providers = {
  anthropic: "Anthropic",
  "openai-codex": "OpenAI Codex",
  "vercel-gateway": "Vercel AI Gateway",
  openrouter: "OpenRouter",
} as const;

export const provider = v.union(
  v.literal("anthropic"),
  v.literal("openai-codex"),
  v.literal("vercel-gateway"),
  v.literal("openrouter"),
);

export const efforts = [
  "provider-default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export const reasoning = v.union(...efforts.map((level) => v.literal(level)));

export const pricing = v.object({
  input: v.number(),
  output: v.number(),
  cacheRead: v.optional(v.number()),
  cacheWrite: v.optional(v.number()),
});

const discovered = v.object({
  slug: v.string(),
  label: v.string(),
  efforts: v.array(reasoning),
  pricing: v.optional(pricing),
});

export const connection = v.object({
  id: v.string(),
  provider,
  label: v.string(),
  models: v.array(discovered),
  priority: v.number(),
  limitedUntil: v.optional(v.number()),
  updated: v.number(),
});
