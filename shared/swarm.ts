import { v } from "convex/values";
import { algorithmSummary } from "./algorithm.ts";
import { reasoning } from "./providers.ts";

export const profile = v.object({
  name: v.string(),
  persona: v.string(),
  model: v.union(v.string(), v.null()),
  reasoning: v.optional(v.union(reasoning, v.null())),
  skills: v.optional(v.union(v.array(v.string()), v.null())),
  integrations: v.array(v.string()),
  enabled: v.boolean(),
});

export const project = v.object({
  name: v.string(),
  directory: v.string(),
  goal: v.string(),
  running: v.boolean(),
  launched: v.boolean(),
  cleanup: v.optional(v.union(v.literal("reset"), v.literal("delete"))),
  lastCleanup: v.optional(v.string()),
});

export const spend = v.object({
  costUsd: v.number(),
  inputTokens: v.number(),
  outputTokens: v.number(),
  turns: v.number(),
});

export const bot = v.object({
  projectId: v.id("projects"),
  profile,
  lead: v.boolean(),
  managedByOperator: v.boolean(),
  status: v.union(
    v.literal("idle"),
    v.literal("queued"),
    v.literal("running"),
    v.literal("error"),
  ),
  error: v.optional(v.string()),
  inbox: v.optional(
    v.union(v.literal("queued"), v.literal("running"), v.literal("error")),
  ),
  chatError: v.optional(v.string()),
  task: v.optional(v.id("posts")),
  spend: v.optional(spend),
  algorithm: v.optional(algorithmSummary),
});

export const turn = v.object({ agentId: v.id("agents"), key: v.string() });

export const limits = {
  projects: 32,
  agents: 16,
  body: 4000,
  idleMs: 180_000,
  leaseGraceMs: 15_000,
  patrolMs: 30_000,
  recheckMs: 120_000,
  workSteps: 20,
  page: 24,
  batch: 16,
  threads: 8,
};
