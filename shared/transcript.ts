import { v } from "convex/values";
import type { Infer } from "convex/values";
import { imageRef } from "./media.ts";

export const phase = v.union(
  v.literal("running"),
  v.literal("done"),
  v.literal("failed"),
  v.literal("cancelled"),
);

export const part = v.object({
  key: v.string(),
  kind: v.union(
    v.literal("assistant"),
    v.literal("reasoning"),
    v.literal("tool"),
    v.literal("context"),
    v.literal("status"),
    v.literal("error"),
  ),
  body: v.string(),
  name: v.optional(v.string()),
  input: v.optional(v.string()),
  exitCode: v.optional(v.union(v.number(), v.null())),
  state: phase,
  revision: v.number(),
});

export type Part = Infer<typeof part>;

export const entry = v.object({
  ...part.fields,
  kind: v.union(
    part.fields.kind,
    v.literal("operator"),
    v.literal("sent"),
    v.literal("start"),
    v.literal("end"),
  ),
  agentId: v.id("agents"),
  projectId: v.id("projects"),
  number: v.number(),
  at: v.number(),
  updated: v.number(),
  runId: v.optional(v.id("transcript")),
  messageId: v.optional(v.id("messages")),
  images: v.optional(v.array(imageRef)),
});

export const windowSize = 24;

export const chunkSize = 32_000;
