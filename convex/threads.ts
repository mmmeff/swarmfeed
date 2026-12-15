import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { limits, turn } from "../shared/swarm.ts";
import type { Doc } from "./_generated/dataModel.js";
import { mutation } from "./_generated/server.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { text } from "./access.ts";
import { release, unlock, wake } from "./activity.ts";
import { conversation, wakeChat } from "./conversation/inbox.ts";
import { endTurn } from "./conversation/journal.ts";

export const brief = v.object({
  id: v.id("threads"),
  instruction: v.string(),
  state: v.string(),
  summary: v.optional(v.string()),
});

export function describe(row: Doc<"threads">) {
  return {
    id: row._id,
    instruction: row.instruction,
    state: row.state,
    ...(row.summary ? { summary: row.summary } : {}),
  };
}

export async function nextThread(ctx: QueryCtx, agent: Doc<"agents">) {
  if (agent.retryThreadId) {
    const thread = await ctx.db.get("threads", agent.retryThreadId);

    if (thread?.state === "queued") return thread;
  }

  const current = await ctx.db
    .query("threads")
    .withIndex("by_state", (q) =>
      q.eq("agentId", agent._id).eq("state", "running"),
    )
    .unique();

  if (current || agent.task) return current;

  return ctx.db
    .query("threads")
    .withIndex("by_state", (q) =>
      q.eq("agentId", agent._id).eq("state", "queued"),
    )
    .first();
}

export async function finishThread(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  state: "done" | "failed",
  summary: string,
) {
  const id = agent.run?.threadId;

  if (!id) return;

  await ctx.db.patch("threads", id, {
    state,
    summary: summary.slice(0, 8000),
    report: true,
    updated: Date.now(),
  });

  await wakeChat(ctx, agent);
}

async function stop(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  project: Doc<"projects">,
  thread: Doc<"threads">,
) {
  if (thread.state !== "queued" && thread.state !== "running") return;

  if (thread.state === "running" || agent.retryThreadId === thread._id) {
    if (thread.state === "running")
      await endTurn(ctx, agent, "cancelled", "Work stopped");

    await unlock(ctx, agent, project);

    await release(ctx, agent, project);

    await ctx.db.patch("agents", agent._id, {
      run: undefined,
      status: agent.retryAfter === undefined ? "queued" : "idle",
      retryThreadId: undefined,
      again: false,
      checkpoint: undefined,
      taskTurns: undefined,
    });
  }

  await ctx.db.patch("threads", thread._id, {
    state: "cancelled",
    report: false,
    updated: Date.now(),
  });
}

const instructionFields = {
  instruction: v.string(),
  requestId: v.string(),
  threadId: v.union(v.null(), v.string()),
};

const operation = v.union(
  v.object({ kind: v.literal("start"), ...instructionFields }),
  v.object({ kind: v.literal("stop"), threadId: v.string() }),
);

async function changeThread(
  ctx: MutationCtx,
  actor: Infer<typeof turn>,
  action: Infer<typeof operation>,
) {
  const { agent, project, dialog } = await conversation(ctx, actor);

  if (dialog.closed) throw new ConvexError("Conversation already closed.");

  const threadId =
    action.threadId === null
      ? null
      : ctx.db.normalizeId("threads", action.threadId);

  const previous = threadId && (await ctx.db.get("threads", threadId));

  if (action.threadId !== null && (!previous || previous.agentId !== agent._id))
    throw new ConvexError("Thread not found for this agent.");

  await ctx.db.patch("agents", agent._id, {
    dialog: { ...dialog, delegated: true },
  });

  if (action.kind === "stop") {
    if (!previous) throw new ConvexError("Choose a thread to stop.");

    await stop(ctx, agent, project, previous);

    return previous._id;
  }

  const requestId = `${dialog.streamId}:${text(action.requestId, 160)}`;

  const prior = await ctx.db
    .query("threads")
    .withIndex("by_request", (q) =>
      q.eq("agentId", agent._id).eq("requestId", requestId),
    )
    .unique();

  if (prior) return prior._id;

  const instruction = text(action.instruction);

  if (previous) await stop(ctx, agent, project, previous);

  const queued = await ctx.db
    .query("threads")
    .withIndex("by_state", (q) =>
      q.eq("agentId", agent._id).eq("state", "queued"),
    )
    .take(limits.threads);

  if (queued.length >= limits.threads)
    throw new ConvexError(
      "Finish or stop queued work before starting another thread.",
    );

  const id = await ctx.db.insert("threads", {
    agentId: agent._id,
    requestId,
    instruction,
    state: "queued",
    report: false,
    updated: Date.now(),
    ...(previous ? { parentId: previous._id } : {}),
  });

  if (agent.status === "error")
    await ctx.db.patch("agents", agent._id, {
      status: "queued",
      error: undefined,
    });
  else if (previous?.state !== "running" && (agent.lead || project.launched))
    await wake(ctx, agent);

  return id;
}

export const change = mutation({
  args: { actor: turn, action: operation },
  returns: v.id("threads"),
  handler: (ctx, { actor, action }) => changeThread(ctx, actor, action),
});

export const start = mutation({
  args: { actor: turn, ...instructionFields },
  returns: v.id("threads"),
  handler: (ctx, { actor, ...input }) =>
    changeThread(ctx, actor, { kind: "start", ...input }),
});
