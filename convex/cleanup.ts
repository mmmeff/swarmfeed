import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api.js";
import { internalMutation, mutation } from "./_generated/server.js";
import { roster } from "./access.ts";
import { operator } from "./env.ts";
import { deleteImages } from "./media/files.ts";
import { stopPatrol } from "./orchestrator.ts";
import { cancelRecovery } from "./conversation/recovery.ts";

const action = v.union(v.literal("reset"), v.literal("delete"));

export const request = mutation({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    action,
    requestId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    operator(args.token);

    const project = await ctx.db.get("projects", args.projectId);

    if (!project || project.lastCleanup === args.requestId) return null;

    if (project.cleanup || !args.requestId || args.requestId.length > 80)
      throw new ConvexError("Project unavailable.");

    await stopPatrol(ctx, project);

    const agents = await roster(ctx, project._id);

    await ctx.db.patch("projects", project._id, {
      running: false,
      launched: false,
      cleanup: args.action,
      lastCleanup: args.requestId,
    });

    await Promise.all(
      agents.map(async (agent) =>
        ctx.db.patch("agents", agent._id, {
          ...(await cancelRecovery(ctx, agent)),
          retryThreadId: undefined,
          status: "idle",
          run: undefined,
          dialog: undefined,
          inbox: undefined,
          chatError: undefined,
          task: undefined,
          spend: undefined,
          checkpoint: undefined,
          lastStarted: undefined,
          feedCursor: undefined,
          interest: undefined,
          taskTurns: undefined,
          again: false,
          error: undefined,
        }),
      ),
    );

    await ctx.scheduler.runAfter(0, internal.cleanup.drain, {
      projectId: project._id,
      requestId: args.requestId,
    });

    return null;
  },
});

export const drain = internalMutation({
  args: { projectId: v.id("projects"), requestId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { projectId } = args;

    const project = await ctx.db.get("projects", projectId);

    if (!project?.cleanup || project.lastCleanup !== args.requestId)
      return null;

    const entries = await ctx.db
      .query("transcript")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .take(16);

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .take(16);

    const events = await ctx.db
      .query("feedEvents")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .take(48);

    const posts = await ctx.db
      .query("posts")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .take(6);

    const agents = await roster(ctx, projectId);

    const threads = await Promise.all(
      agents.map((agent) =>
        ctx.db
          .query("threads")
          .withIndex("by_updated", (q) => q.eq("agentId", agent._id))
          .take(6),
      ),
    );

    const images = [...entries, ...messages].flatMap((row) => row.images ?? []);

    await Promise.all(
      entries.map((row) => ctx.db.delete("transcript", row._id)),
    );

    await Promise.all(
      messages.map((row) => ctx.db.delete("messages", row._id)),
    );

    await Promise.all(
      events.map((row) => ctx.db.delete("feedEvents", row._id)),
    );

    await Promise.all(
      threads.flat().map((row) => ctx.db.delete("threads", row._id)),
    );

    await Promise.all(
      posts.map(async (post) => {
        const comments = await ctx.db
          .query("comments")
          .withIndex("by_post", (q) => q.eq("postId", post._id))
          .take(8);

        for (const comment of comments)
          if (comment.images) images.push(...comment.images);

        await Promise.all(
          comments.map((comment) => ctx.db.delete("comments", comment._id)),
        );

        if (comments.length < 8) {
          if (post.images) images.push(...post.images);

          await ctx.db.delete("posts", post._id);
        }
      }),
    );

    await deleteImages(ctx, images);

    if (
      entries.length ||
      messages.length ||
      events.length ||
      posts.length ||
      threads.some((rows) => rows.length)
    ) {
      await ctx.scheduler.runAfter(0, internal.cleanup.drain, args);
    } else if (project.cleanup === "delete") {
      await Promise.all(
        agents.map((agent) => ctx.db.delete("agents", agent._id)),
      );

      await ctx.db.delete("projects", projectId);
    } else await ctx.db.patch("projects", projectId, { cleanup: undefined });

    return null;
  },
});
