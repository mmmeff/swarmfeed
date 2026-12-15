import { ConvexError, v } from "convex/values";
import { limits, profile, turn } from "../shared/swarm.ts";
import { internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { mutation } from "./_generated/server.js";
import { authenticate, options, roster } from "./access.ts";
import { wake } from "./activity.ts";
import {
  mentionedAgents,
  routePost,
  routingContext,
} from "./algorithm/engine.ts";
import { publish } from "./timeline.ts";
import { saveBot } from "./members.ts";
import { wakeRecovery } from "./conversation/recovery.ts";

async function cancelPending(ctx: MutationCtx, project: Doc<"projects">) {
  if (!project.patrolId) return;

  const scheduled = await ctx.db.system.get(
    "_scheduled_functions",
    project.patrolId,
  );

  if (scheduled?.state.kind === "pending")
    await ctx.scheduler.cancel(project.patrolId);
}

export async function stopPatrol(ctx: MutationCtx, project: Doc<"projects">) {
  if (!project.patrolId) return;

  await cancelPending(ctx, project);

  await ctx.db.patch("projects", project._id, { patrolId: undefined });
}

async function enqueuePatrol(ctx: MutationCtx, projectId: Id<"projects">) {
  const patrolId: Id<"_scheduled_functions"> = await ctx.scheduler.runAfter(
    limits.patrolMs,
    internal.runner.patrol,
    { projectId },
  );

  await ctx.db.patch("projects", projectId, { patrolId });

  return patrolId;
}

export async function schedulePatrol(
  ctx: MutationCtx,
  project: Doc<"projects">,
) {
  await cancelPending(ctx, project);

  await enqueuePatrol(ctx, project._id);
}

async function reviewOpenPosts(ctx: MutationCtx, project: Doc<"projects">) {
  const context = await routingContext(ctx, project._id);

  await Promise.all(
    context.routes.map(async ({ agent }) => {
      if (
        agent.status === "idle" &&
        agent.retryAfter !== undefined &&
        agent.retryAfter <= Date.now()
      )
        await wakeRecovery(ctx, agent, false);

      if (
        agent.chatRetry?.after !== undefined &&
        agent.chatRetry.after <= Date.now()
      )
        await wakeRecovery(ctx, agent, true);
    }),
  );

  const pending = new Set<Id<"agents">>();

  for (const post of context.posts.values()) {
    for (const id of post.pendingMentions ?? []) pending.add(id);

    for (const id of post.leadMentions ?? []) pending.add(id);
  }

  const idle = context.routes.filter(
    ({ agent }) => agent.status === "idle" && agent.retryAfter === undefined,
  );

  if (!idle.length) return;

  const cutoff = Date.now() - limits.recheckMs;
  const eligible = new Set<Doc<"agents">>();

  for (const { agent } of idle) if (pending.has(agent._id)) eligible.add(agent);

  await Promise.all(
    context.open.map(async (post) => {
      if (
        post.reader ||
        post.pendingMentions?.length ||
        post.leadMentions?.length
      )
        return;

      if (
        post.bestFit &&
        context.routes.some(
          ({ agent }) => agent._id === post.bestFit && agent.status !== "idle",
        )
      )
        return;

      const recipients = await routePost(ctx, project, post, {
        context,
        eligible: (agent) => {
          if (
            agent.status !== "idle" ||
            agent.retryAfter !== undefined ||
            agent.task ||
            agent._id === post.author
          )
            return false;

          const last = agent.lastStarted ?? 0;

          return (
            !post.seenBy.includes(agent._id) ||
            context.latest > last ||
            (post.activity <= cutoff && last <= cutoff)
          );
        },
      });

      for (const agent of recipients) eligible.add(agent);

      const seenBy = post.seenBy.filter(
        (id) => !recipients.some((agent) => agent._id === id),
      );

      if (seenBy.length !== post.seenBy.length)
        await ctx.db.patch("posts", post._id, { seenBy });
    }),
  );

  await Promise.all(Array.from(eligible, (agent) => wake(ctx, agent)));
}

export async function runPatrol(
  ctx: MutationCtx,
  { projectId }: { projectId: Id<"projects"> },
) {
  const project = await ctx.db.get("projects", projectId);

  if (!project?.running || !project.launched || project.cleanup) {
    if (project?.patrolId)
      await ctx.db.patch("projects", projectId, { patrolId: undefined });

    return null;
  }

  await reviewOpenPosts(ctx, project);

  if (project.patrolId) {
    const scheduled = await ctx.db.system.get(
      "_scheduled_functions",
      project.patrolId,
    );

    if (
      scheduled?.state.kind === "pending" &&
      scheduled.scheduledTime > Date.now()
    )
      return project.patrolId;
  }

  return enqueuePatrol(ctx, projectId);
}

export const launch = mutation({
  args: { actor: turn, bots: v.array(profile), tasks: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { actor, bots, tasks }) => {
    const { agent, project, run } = await authenticate(ctx, actor);

    if (!agent.lead || run.mode !== "kickoff")
      throw new ConvexError("Only the orchestrator can launch the swarm.");

    if (project.launched) return null;

    if (
      !tasks.length ||
      tasks.length > limits.agents ||
      bots.length >= limits.agents
    )
      throw new ConvexError(
        "Post 1 to 16 distinct tasks and configure up to 15 workers.",
      );

    const existing = await roster(ctx, project._id);

    if (
      existing.length + bots.length > limits.agents ||
      new Set(bots.map((bot) => bot.name.trim().toLowerCase())).size !==
        bots.length
    )
      throw new ConvexError(
        "Choose unique handles and keep the swarm within 16 members.",
      );

    if (bots.length) {
      const batch = { bots: existing, allowed: await options(ctx) };

      await Promise.all(
        bots.map((bot) =>
          saveBot(ctx, project, bot, "orchestrator", undefined, batch),
        ),
      );
    }

    const members = await roster(ctx, project._id);

    if (!members.some((bot) => !bot.lead && bot.profile.enabled))
      throw new ConvexError("Enable at least one worker to take the tasks.");

    await ctx.db.patch("projects", project._id, { launched: true });

    const requests = new Set(tasks.map((body) => body.trim()));

    const posts = await Promise.all(
      Array.from(requests, async (task) =>
        publish(
          ctx,
          project._id,
          agent._id,
          task,
          true,
          crypto.randomUUID(),
          undefined,
          undefined,
          await mentionedAgents(ctx, project._id, task, agent, members),
        ),
      ),
    );

    const context = await routingContext(ctx, project._id);

    const groups = await Promise.all(
      posts.map((post) =>
        routePost(ctx, project, post, { context, except: agent._id }),
      ),
    );

    await Promise.all(
      Array.from(new Set(groups.flat()), (member) => wake(ctx, member)),
    );

    await schedulePatrol(ctx, project);

    return null;
  },
});

export const manage = mutation({
  args: { actor: turn, agentId: v.optional(v.string()), profile },
  returns: v.id("agents"),
  handler: async (ctx, args) => {
    const { agent, project } = await authenticate(ctx, args.actor);

    if (!agent.lead || !project.launched)
      throw new ConvexError(
        "Only the project's orchestrator can manage the running swarm.",
      );

    return saveBot(ctx, project, args.profile, "orchestrator", args.agentId);
  },
});
