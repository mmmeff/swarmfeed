import { v } from "convex/values";
import type { Infer } from "convex/values";
import type { turn } from "../../shared/swarm.ts";
import { internal } from "../_generated/api.js";
import type { Doc, Id } from "../_generated/dataModel.js";
import { internalMutation } from "../_generated/server.js";
import type { MutationCtx } from "../_generated/server.js";
import { getProject } from "../access.ts";
import { release, unlock, wake } from "../activity.ts";
import { finishThread } from "../threads.ts";
import { finishChat, wakeChat } from "./inbox.ts";
import { endTurn, workCheckpoint } from "./journal.ts";

type Agent = Doc<"agents">;

const delays = [15_000, 30_000, 60_000, 120_000, 180_000, 300_000];

async function cancel(ctx: MutationCtx, id?: Id<"_scheduled_functions">) {
  if (!id) return;

  const job = await ctx.db.system.get("_scheduled_functions", id);

  if (job?.state.kind === "pending") await ctx.scheduler.cancel(id);
}

export async function cancelRecovery(ctx: MutationCtx, agent: Agent) {
  await cancel(ctx, agent.retryId);

  await cancel(ctx, agent.chatRetry?.id);

  return {
    retryCount: undefined,
    retryAfter: undefined,
    retryId: undefined,
    chatRetry: undefined,
  };
}

export async function wakeRecovery(
  ctx: MutationCtx,
  agent: Agent,
  chat: boolean,
  enabled = true,
) {
  if (chat) {
    const { chatRetry, ...ready } = agent;

    if (chatRetry?.after === undefined) return;

    await ctx.db.patch("agents", agent._id, {
      chatRetry: { count: chatRetry.count },
    });

    if (enabled) await wakeChat(ctx, ready);
  } else {
    const { retryAfter, ...ready } = agent;

    if (retryAfter === undefined) return;

    await ctx.db.patch("agents", agent._id, {
      retryId: undefined,
      retryAfter: undefined,
    });

    if (enabled) await wake(ctx, ready);
  }
}

export const recover = internalMutation({
  args: {
    agentId: v.id("agents"),
    chat: v.optional(v.boolean()),
    expected: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { agentId, chat = false, expected }) => {
    const agent = await ctx.db.get("agents", agentId);

    if (!agent) return null;

    const after = chat ? agent.chatRetry?.after : agent.retryAfter;

    if (after === undefined || (expected !== undefined && expected !== after))
      return null;

    if (expected === undefined)
      await cancel(ctx, chat ? agent.chatRetry?.id : agent.retryId);

    const project = await ctx.db.get("projects", agent.projectId);

    await wakeRecovery(
      ctx,
      agent,
      chat,
      Boolean(agent.profile.enabled && project?.running && !project.cleanup),
    );

    return null;
  },
});

export async function retryTurn(
  ctx: MutationCtx,
  agent: Agent,
  project: Doc<"projects">,
  chat: boolean,
  detail: string,
  spending: Agent["spend"],
  retryAfterMs = 0,
) {
  const attempt = (chat ? agent.chatRetry?.count : agent.retryCount) ?? 0;
  const delay = delays.at(attempt);

  if (delay === undefined || !project.running || project.cleanup) return false;

  const count = attempt + 1;

  const delayMs = Math.max(
    delay,
    Number.isFinite(retryAfterMs) ? retryAfterMs : 0,
  );

  const after = Date.now() + delayMs;
  const run = chat ? agent.dialog : agent.run;

  await endTurn(
    ctx,
    agent,
    "failed",
    `${detail} — automatic retry ${count}/${delays.length} in ${Math.round(delayMs / 1000)}s`,
    run?.streamId,
  );

  await cancel(ctx, chat ? agent.chatRetry?.id : agent.retryId);

  const id: Id<"_scheduled_functions"> = await ctx.scheduler.runAfter(
    delayMs,
    internal.conversation.recovery.recover,
    { agentId: agent._id, chat, expected: after },
  );

  if (chat) {
    await ctx.db.patch("agents", agent._id, {
      spend: spending,
      dialog: undefined,
      inbox: undefined,
      chatError: undefined,
      chatRetry: { count, after, id },
    });

    return true;
  }

  await unlock(ctx, agent, project, "interrupted");

  const threadId = agent.run?.threadId;

  if (threadId)
    await ctx.db.patch("threads", threadId, {
      state: "queued",
      updated: Date.now(),
    });

  const recent = run?.streamId
    ? await workCheckpoint(ctx, run.streamId)
    : undefined;

  await ctx.db.patch("agents", agent._id, {
    spend: spending,
    status: "idle",
    error: undefined,
    run: undefined,
    again: false,
    checkpoint: recent === "[]" ? agent.checkpoint : recent,
    retryThreadId: threadId,
    retryCount: count,
    retryAfter: after,
    retryId: id,
  });

  return true;
}

export async function fail(
  ctx: MutationCtx,
  agent: Agent,
  project: Doc<"projects">,
  error: string,
  spending = agent.spend,
  exhausted = false,
) {
  await unlock(ctx, agent, project);

  await release(ctx, agent, project);

  await endTurn(ctx, agent, "failed", error);

  const threadId = agent.run?.threadId;

  if (threadId) await finishThread(ctx, agent, "failed", error);

  const resumeFeed = threadId && !exhausted;

  await ctx.db.patch("agents", agent._id, {
    spend: spending,
    status: resumeFeed ? "queued" : "error",
    error: resumeFeed ? undefined : error,
    run: undefined,
    again: false,
    checkpoint: exhausted && threadId ? agent.checkpoint : undefined,
    taskTurns: undefined,
    retryCount: undefined,
    retryThreadId: exhausted ? threadId : undefined,
  });
}

export async function expireTurn(
  ctx: MutationCtx,
  { actor }: { actor: Infer<typeof turn> },
) {
  const agent = await ctx.db.get("agents", actor.agentId);

  const until =
    agent?.dialog?.key === actor.key
      ? agent.dialog.until
      : agent?.run?.key === actor.key
        ? agent.run.until
        : undefined;

  if (until && until > Date.now()) {
    await ctx.scheduler.runAt(until, internal.runner.expire, { actor });

    return null;
  }

  if (agent?.dialog?.key === actor.key)
    await finishChat(ctx, agent, "Conversation timed out. Retry to continue.");
  else if (agent?.run?.key === actor.key)
    await fail(
      ctx,
      agent,
      await getProject(ctx, agent.projectId),
      "No activity from the host. Check the connection and resume this bot.",
    );

  return null;
}
