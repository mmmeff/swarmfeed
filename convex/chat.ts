import { ConvexError, v } from "convex/values";
import { limits, turn } from "../shared/swarm.ts";
import { backstage } from "../shared/social.ts";
import { imageUpload, imageView } from "../shared/media.ts";
import { mutation, query } from "./_generated/server.js";
import type { Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { getProject, options, roster, text } from "./access.ts";
import { unlock } from "./activity.ts";
import { configured, checkSelection } from "./harness.ts";
import {
  acknowledge,
  conversation,
  resetConversation,
  wakeChat,
} from "./conversation/inbox.ts";
import { messagesFor, priorMessage } from "./conversation/messages.ts";
import { host, operator } from "./env.ts";
import { endTurn, writeEntry } from "./conversation/journal.ts";
import { runPatrol } from "./orchestrator.ts";
import { message } from "./records.ts";
import { attachmentBody, validateUploads, withImages } from "./media/files.ts";

const address = {
  token: v.string(),
  projectId: v.id("projects"),
  agentId: v.optional(v.id("agents")),
};

async function recipient(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  agentId?: Id<"agents">,
) {
  const agent = (await roster(ctx, projectId)).find((bot) =>
    agentId ? bot._id === agentId : bot.lead,
  );

  if (!agent) throw new ConvexError("Bot not found in this project.");

  return agent;
}

async function enabledRecipient(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  agentId?: Id<"agents">,
) {
  const agent = await recipient(ctx, projectId, agentId);

  if (!agent.profile.enabled) throw new ConvexError("This bot is disabled.");

  return agent;
}

export const history = query({
  args: {
    ...address,
    before: v.optional(v.number()),
  },
  returns: v.array(
    v.object({
      _id: v.id("messages"),
      _creationTime: v.number(),
      ...message.fields,
      images: v.optional(v.array(imageView)),
    }),
  ),
  handler: async (ctx, { token, projectId, agentId, before }) => {
    operator(token);

    const target = await recipient(ctx, projectId, agentId);

    const messages = await messagesFor(ctx, target, undefined, before);

    for (const row of messages) {
      if (target.dialog?.messages.includes(row._id)) row.pending = false;
    }

    return Promise.all(messages.map((row) => withImages(ctx, row)));
  },
});

export const send = mutation({
  args: {
    ...address,
    requestId: v.string(),
    body: v.string(),
    images: v.optional(v.array(imageUpload)),
  },
  returns: v.id("messages"),
  handler: async (ctx, args) => {
    operator(args.token);

    const project = await getProject(ctx, args.projectId);

    const target = await enabledRecipient(ctx, project._id, args.agentId);

    const requestId = text(args.requestId, 128);

    const prior = await priorMessage(ctx, target, requestId);

    if (prior) return prior._id;

    const catalog = await options(ctx);

    const harness = configured(catalog);

    checkSelection(
      target.lead ? harness.orchestrator : harness.agent,
      target.profile,
      catalog.models,
    );

    const images = await validateUploads(ctx, project._id, args.images);

    const body = attachmentBody(args.body, images);

    const id = await ctx.db.insert("messages", {
      logged: true,
      projectId: project._id,
      agentId: target._id,
      body,
      ...(images ? { images } : {}),
      requestId,
      fromLead: false,
      pending: true,
    });

    await writeEntry(ctx, target, {
      kind: "operator",
      state: "done",
      body,
      ...(images ? { images } : {}),
      messageId: id,
    });

    if (project.running) await wakeChat(ctx, target, true);

    return id;
  },
});

export const deliver = mutation({
  args: {
    actor: turn,
    body: v.string(),
    requestId: v.string(),
    final: v.boolean(),
  },
  returns: v.id("messages"),
  handler: async (ctx, args) => {
    const { agent, project, dialog } = await conversation(ctx, args.actor);

    const requestId = `${dialog.streamId}:${text(args.requestId, 160)}`;

    const prior = await priorMessage(ctx, agent, requestId);

    if (prior) return prior._id;

    if (dialog.closed) throw new ConvexError("Conversation already closed.");

    const body = text(args.body, 32_000);

    if (backstage(body))
      throw new ConvexError(
        "Describe the project result or blocker without internal coordination details.",
      );

    const id = await ctx.db.insert("messages", {
      projectId: project._id,
      agentId: agent._id,
      body,
      requestId,
      fromLead: true,
      pending: false,
      logged: true,
      runId: dialog.streamId,
    });

    await writeEntry(ctx, agent, {
      kind: "sent",
      body,
      state: "done",
      messageId: id,
      runId: dialog.streamId,
    });

    if (args.final) await acknowledge(ctx, dialog);

    await ctx.db.patch("agents", agent._id, {
      dialog: { ...dialog, sent: true, closed: args.final },
    });

    return id;
  },
});

export const retry = mutation({
  args: address,
  returns: v.null(),
  handler: async (ctx, { token, projectId, agentId }) => {
    operator(token);

    const project = await getProject(ctx, projectId);

    const target = await enabledRecipient(ctx, projectId, agentId);

    if (project.running && target.inbox === "error")
      await wakeChat(ctx, target);

    return null;
  },
});

export const restore = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, { token }) => {
    host(token);

    const projects = await ctx.db.query("projects").take(limits.projects);

    await Promise.all(
      projects.map(async (project) => {
        if (!project.running || project.cleanup) return;

        const agents = await roster(ctx, project._id);

        await Promise.all(
          agents.map(async (agent) => {
            if (!agent.profile.enabled) return;

            if (
              agent.inbox !== "error" &&
              (agent.lead || agent.inbox || agent.dialog)
            )
              await resetConversation(ctx, agent, true, "Host restarted");

            if (!agent.run) return;

            await endTurn(ctx, agent, "cancelled", "Host reloaded");

            await unlock(ctx, agent, project, "interrupted");

            await ctx.db.patch("agents", agent._id, {
              run: undefined,
              status: "queued",
              again: false,
            });
          }),
        );

        if (project.launched) await runPatrol(ctx, { projectId: project._id });
      }),
    );

    return null;
  },
});
