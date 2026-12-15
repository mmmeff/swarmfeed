import { ConvexError } from "convex/values";
import type { Infer } from "convex/values";
import { summarizeInterest } from "../shared/algorithm.ts";
import type { turn } from "../shared/swarm.ts";
import { limits } from "../shared/swarm.ts";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { available } from "./harness.ts";

export function text(value: string, max = limits.body) {
  const clean = value.trim();

  if (!clean || clean.length > max)
    throw new ConvexError(`Enter 1 to ${max} characters.`);

  return clean;
}

export async function getProject(ctx: QueryCtx, id: Id<"projects">) {
  const project = await ctx.db.get("projects", id);

  if (!project) throw new ConvexError("Project not found.");

  if (project.cleanup) throw new ConvexError("Project is being cleared.");

  return project;
}

export function roster(ctx: QueryCtx, id: Id<"projects">) {
  return ctx.db
    .query("agents")
    .withIndex("by_project", (q) => q.eq("projectId", id))
    .take(limits.agents);
}

export function visibleBot(agent: Doc<"agents">) {
  const {
    _id,
    projectId,
    lead,
    managedByOperator,
    profile,
    status,
    error,
    task,
    inbox,
    chatError,
  } = agent;

  const activity = !profile.enabled
    ? "Bot disabled"
    : agent.dialog
      ? "Writing a reply"
      : (agent.run?.activity ??
        (agent.run?.mode === "kickoff"
          ? "Planning the project"
          : agent.run?.mode === "thread"
            ? "Working on request"
            : agent.run
              ? "Reading updates"
              : inbox === "queued" || status === "queued"
                ? "Starting work"
                : status === "error" || inbox === "error"
                  ? "Needs attention"
                  : "Standing by"));

  return {
    _id,
    projectId,
    lead,
    managedByOperator,
    profile,
    status,
    activity,
    ...(inbox ? { inbox } : {}),
    ...(chatError ? { chatError } : {}),
    ...(error ? { error } : {}),
    ...(task ? { task } : {}),
    ...(agent.spend ? { spend: agent.spend } : {}),
    ...(agent.interest ? { algorithm: summarizeInterest(agent.interest) } : {}),
  };
}

export async function authenticate(
  ctx: QueryCtx,
  { agentId, key }: Infer<typeof turn>,
  lane: "work" | "chat" | "stream" = "work",
) {
  const agent = await ctx.db.get("agents", agentId);

  const dialog = agent?.dialog;

  const run =
    lane === "chat" || (lane === "stream" && dialog?.key === key)
      ? dialog
      : agent?.run;

  if (
    !agent ||
    !run ||
    run.key !== key ||
    run.until <= Date.now() ||
    !agent.profile.enabled
  )
    throw new ConvexError("Turn expired or cancelled.");

  const project = await getProject(ctx, agent.projectId);

  if (!project.running) throw new ConvexError("Project paused.");

  return { agent, project, run };
}

export async function options(ctx: QueryCtx) {
  const current = await ctx.db.query("settings").unique();

  if (!current) throw new ConvexError("Start the Swarmfeed host first.");

  return (await available(ctx, current)).catalog;
}
