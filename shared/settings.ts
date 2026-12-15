import { v } from "convex/values";
import type { Infer } from "convex/values";

export const resource = v.union(
  v.object({
    kind: v.literal("model"),
    provider: v.string(),
    model: v.string(),
    baseURL: v.string(),
  }),
  v.object({
    kind: v.literal("skill"),
    name: v.string(),
    description: v.optional(v.string()),
    instructions: v.string(),
  }),
  v.object({ kind: v.literal("mcp"), name: v.string(), url: v.string() }),
);

export type Resource = Infer<typeof resource>;

export const binding = v.object({
  kind: v.union(v.literal("model"), v.literal("mcp")),
  name: v.string(),
  url: v.string(),
  variable: v.string(),
  ready: v.boolean(),
});

export const inventory = v.object({
  entries: v.array(resource),
  bindings: v.array(binding),
});

export function resourceName(entry: Resource) {
  return entry.kind === "model"
    ? `${entry.provider}/${entry.model}`
    : entry.name;
}

export function credentialFor(
  entry: Resource,
  bindings: Infer<typeof binding>[],
) {
  if (entry.kind === "skill") return undefined;

  const name = entry.kind === "model" ? entry.provider : entry.name;
  const url = entry.kind === "model" ? entry.baseURL : entry.url;

  return bindings.find(
    (item) =>
      item.kind === entry.kind && item.name === name && item.url === url,
  );
}
