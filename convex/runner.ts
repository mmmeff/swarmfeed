import { ConvexError, v } from "convex/values";
import { resource, resourceName } from "../shared/settings.ts";
import { effectiveCatalog, selection } from "../shared/harness.ts";
import { limits, spend, turn } from "../shared/swarm.ts";
import { imageView } from "../shared/media.ts";
import { internal } from "./_generated/api.js";
import { internalMutation, mutation, query } from "./_generated/server.js";
import {
  authenticate,
  getProject,
  roster,
  text,
  visibleBot,
} from "./access.ts";
import { unlock } from "./activity.ts";
import { configuration } from "./catalog.ts";
import { host } from "./env.ts";
import { accumulatedSpend, available, planTurn } from "./harness.ts";
import { finishChat, inbox } from "./conversation/inbox.ts";
import { expireTurn, fail, retryTurn } from "./conversation/recovery.ts";
import { messagesFor } from "./conversation/messages.ts";
import { brief, describe, finishThread, nextThread } from "./threads.ts";
import { endTurn, workCheckpoint, writeEntry } from "./conversation/journal.ts";
import { publicBot, publicProject } from "./records.ts";
import { ranked } from "./timeline.ts";
import { flushSkipped } from "./algorithm/engine.ts";
import { withImages } from "./media/files.ts";
import { runPatrol, schedulePatrol } from "./orchestrator.ts";
import { visibleProject } from "./projects.ts";

const exchange = v.object({
  body: v.string(),
  images: v.optional(v.array(imageView)),
  fromLead: v.boolean(),
  pending: v.boolean(),
});

const job = v.object({
  project: publicProject,
  resources: v.array(resource),
  catalog: effectiveCatalog,
  selection,
  candidates: v.array(v.string()),
  agent: publicBot,
  swarm: v.array(publicBot),
  handles: v.array(v.object({ id: v.id("agents"), name: v.string() })),
  mode: v.union(
    v.literal("kickoff"),
    v.literal("chat"),
    v.literal("feed"),
    v.literal("thread"),
  ),
  threads: v.array(brief),
  reports: v.array(brief),
  thread: v.optional(brief),
  parent: v.optional(brief),
  checkpoint: v.optional(v.string()),
  chat: v.array(exchange),
});

export const patrol = internalMutation({
  args: { projectId: v.id("projects") },
  returns: v.union(v.id("_scheduled_functions"), v.null()),
  handler: runPatrol,
});

export const queue = query({
  args: { token: v.string() },
  returns: v.object({
    waiting: v.array(v.id("agents")),
    conversations: v.array(v.id("agents")),
    running: v.array(turn),
  }),
  handler: async (ctx, { token }) => {
    host(token);

    const waiting = await ctx.db
      .query("agents")
      .withIndex("by_status", (q) => q.eq("status", "queued"))
      .take(32);

    const running = await ctx.db
      .query("agents")
      .withIndex("by_status", (q) => q.eq("status", "running"))
      .take(limits.agents * limits.projects);

    const conversations = await ctx.db
      .query("agents")
      .withIndex("by_inbox", (q) => q.eq("inbox", "queued"))
      .take(limits.projects * limits.agents);

    const talking = await ctx.db
      .query("agents")
      .withIndex("by_inbox", (q) => q.eq("inbox", "running"))
      .take(limits.projects * limits.agents);

    return {
      waiting: waiting.map((bot) => bot._id),
      conversations: conversations.map((bot) => bot._id),
      running: [
        ...running.flatMap((bot) =>
          bot.run ? [{ agentId: bot._id, key: bot.run.key }] : [],
        ),
        ...talking.flatMap((bot) =>
          bot.dialog ? [{ agentId: bot._id, key: bot.dialog.key }] : [],
        ),
      ],
    };
  },
});

export const acquire = mutation({
  args: { token: v.string(), actor: turn, chat: v.optional(v.boolean()) },
  returns: v.union(job, v.null()),
  handler: async (ctx, { token, actor, chat }) => {
    host(token);

    const agent = await ctx.db.get("agents", actor.agentId);

    if (
      !agent?.profile.enabled ||
      (chat ? agent.inbox !== "queued" : agent.status !== "queued")
    )
      return null;

    const key = text(actor.key, 128);

    if (key === agent.run?.key || key === agent.dialog?.key)
      throw new ConvexError("Duplicate turn key.");

    const project = await getProject(ctx, agent.projectId);

    if (!project.running || (!chat && !project.launched && !agent.lead))
      return null;

    const { pending, reports } = chat
      ? await inbox(ctx, agent)
      : { pending: [], reports: [] };

    if (chat && !pending.length && !reports.length) {
      await ctx.db.patch("agents", agent._id, {
        inbox: undefined,
        chatRetry: undefined,
      });

      return null;
    }

    const thread =
      !chat && project.launched ? await nextThread(ctx, agent) : null;

    const parent = thread?.parentId
      ? await ctx.db.get("threads", thread.parentId)
      : null;

    const threads = chat
      ? await ctx.db
          .query("threads")
          .withIndex("by_updated", (q) => q.eq("agentId", agent._id))
          .order("desc")
          .take(limits.threads + 1)
      : [];

    const mode = chat
      ? ("chat" as const)
      : !project.launched
        ? ("kickoff" as const)
        : thread
          ? ("thread" as const)
          : ("feed" as const);

    const feed =
      mode === "feed" && !agent.task && (await ranked(ctx, agent, true));

    if (feed && feed.matched === 0) {
      await ctx.db.patch("agents", agent._id, {
        status: "idle",
        retryCount: undefined,
        checkpoint: undefined,
      });

      return null;
    }

    const history =
      mode === "chat"
        ? (await messagesFor(ctx, agent, false)).toReversed()
        : [];

    const until = Date.now() + limits.idleMs + limits.leaseGraceMs;

    const members = await roster(ctx, project._id);

    const settings = await configuration(ctx);

    const options = await available(ctx, settings.current);

    const plan = planTurn(agent, options);

    if (plan.problem !== undefined) {
      await ctx.db.patch(
        "agents",
        actor.agentId,
        chat
          ? { inbox: "error", chatError: plan.problem }
          : { status: "error", error: plan.problem },
      );

      return null;
    }

    const { selected, model, candidates } = plan;

    const title =
      mode === "kickoff"
        ? "Swarm kickoff"
        : mode === "chat"
          ? pending.length
            ? "Private conversation"
            : "Work update"
          : thread
            ? thread.instruction.slice(0, 120)
            : agent.task
              ? "Continue task"
              : "Feed activity";

    const streamId = await writeEntry(ctx, agent, {
      kind: "start",
      body: title,
      name: selected.model,
      state: "running",
    });

    if (mode === "chat") {
      await ctx.db.patch("agents", agent._id, {
        inbox: "running",
        dialog: {
          key,
          until,
          streamId,
          mode,
          messages: pending.map((row) => row._id),
          reports: reports.map((row) => row._id),
          sent: false,
          delegated: false,
          closed: false,
        },
      });
    } else {
      if (thread)
        await ctx.db.patch("threads", thread._id, {
          state: "running",
          updated: Date.now(),
          streamId,
        });

      await ctx.db.patch("agents", agent._id, {
        status: "running",
        lastStarted: Date.now(),
        retryThreadId: undefined,
        again: false,
        ...(agent.interest?.served?.length
          ? { interest: { ...agent.interest, served: [] } }
          : {}),
        run: {
          key,
          until,
          mode,
          streamId,
          messages: [],
          ...(thread ? { threadId: thread._id } : {}),
        },
      });
    }

    await ctx.scheduler.runAt(until, internal.runner.expire, { actor });

    return {
      agent: visibleBot(agent),
      catalog: options.catalog,
      selection: selected,
      ...(!chat && agent.checkpoint ? { checkpoint: agent.checkpoint } : {}),
      candidates,
      resources: settings.entries.filter((entry) => {
        if (entry.kind === "model")
          return !model?.connection && resourceName(entry) === selected.model;

        if (chat) return false;

        return entry.kind === "skill"
          ? (agent.profile.skills?.includes(entry.name) ?? true)
          : agent.profile.integrations.includes(entry.name);
      }),
      project: visibleProject(project),
      mode,
      threads: threads.map(describe),
      reports: reports.map(describe),
      ...(thread ? { thread: describe(thread) } : {}),
      ...(parent ? { parent: describe(parent) } : {}),
      handles: members.map((bot) => ({ id: bot._id, name: bot.profile.name })),
      swarm: agent.lead ? members.map(visibleBot) : [],
      chat: await Promise.all(
        [...history, ...pending].map(
          ({ body, fromLead, pending: unanswered, images }) =>
            withImages(ctx, { body, fromLead, pending: unanswered, images }),
        ),
      ),
    };
  },
});

export const permission = query({
  args: { actor: turn },
  returns: v.union(v.id("posts"), v.id("threads")),
  handler: async (ctx, { actor }) => {
    const { agent } = await authenticate(ctx, actor);

    if (agent.run?.threadId) return agent.run.threadId;

    if (!agent.task)
      throw new ConvexError("Claim a reserved task before using the shell.");

    return agent.task;
  },
});

export const expire = internalMutation({
  args: { actor: turn },
  returns: v.null(),
  handler: expireTurn,
});

export const finish = mutation({
  args: {
    actor: turn,
    error: v.optional(v.string()),
    transient: v.optional(v.boolean()),
    retryAfterMs: v.optional(v.number()),
    summary: v.optional(v.string()),
    more: v.optional(v.boolean()),
    usage: v.optional(spend.omit("turns")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const agent = await ctx.db.get("agents", args.actor.agentId);

    const chat = agent?.dialog?.key === args.actor.key;

    const active = agent?.run;

    if (!agent || (!chat && active?.key !== args.actor.key)) return null;

    const { project } = await authenticate(
      ctx,
      args.actor,
      chat ? "chat" : "work",
    );

    if (project.launched && !project.patrolId)
      await schedulePatrol(ctx, project);

    const spending = accumulatedSpend(agent, args.usage);
    const detail = args.error ? text(args.error, 300) : undefined;

    if (
      detail &&
      args.transient &&
      !(chat && agent.dialog?.closed) &&
      (await retryTurn(
        ctx,
        agent,
        project,
        chat,
        detail,
        spending,
        args.retryAfterMs,
      ))
    )
      return null;

    if (chat) {
      await finishChat(ctx, agent, detail, spending);

      return null;
    }

    if (!active) return null;

    const error =
      detail ??
      (!project.launched && !args.more
        ? "The orchestrator did not launch the swarm."
        : undefined);

    if (error) {
      await fail(ctx, agent, project, error, spending, args.transient);

      return null;
    }

    const continuing = Boolean(
      agent.task || (args.more && (active.threadId || !project.launched)),
    );

    const checkpoint =
      continuing && active.streamId
        ? await workCheckpoint(ctx, active.streamId)
        : undefined;

    const repeats =
      checkpoint && checkpoint === agent.checkpoint
        ? (agent.taskTurns ?? 0) + 1
        : 0;

    if (repeats >= 3) {
      await fail(
        ctx,
        agent,
        project,
        "Work repeated without new results. Check the last actions before resuming.",
        spending,
      );

      return null;
    }

    if (active.threadId && !continuing)
      await finishThread(
        ctx,
        agent,
        "done",
        args.summary?.trim() ||
          "Work ended without a summary. Check the feed for results.",
      );

    await endTurn(
      ctx,
      agent,
      "done",
      continuing ? "Work continues" : "Turn complete",
    );

    if (active.mode === "feed") await flushSkipped(ctx, agent);

    const passed = await unlock(ctx, agent, project, "passed");

    const needsTurn =
      agent.again ||
      continuing ||
      passed ||
      active.mode === "thread" ||
      (await nextThread(ctx, agent));

    await ctx.db.patch("agents", agent._id, {
      spend: spending,
      status: needsTurn ? "queued" : "idle",
      run: undefined,
      again: false,
      checkpoint,
      taskTurns: repeats || undefined,
      retryCount: undefined,
      retryId: undefined,
      retryAfter: undefined,
    });

    return null;
  },
});
