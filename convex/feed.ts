import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { limits, turn } from "../shared/swarm.ts";
import { postProblem } from "../shared/social.ts";
import { imageUpload } from "../shared/media.ts";
import type { Doc } from "./_generated/dataModel.js";
import { mutation, query } from "./_generated/server.js";
import { authenticate, text } from "./access.ts";
import { recordFeedEvent } from "./algorithm/activity.ts";
import { learnFromEvent, mentionedAgents } from "./algorithm/engine.ts";
import { feedbackTarget } from "./algorithm/feedback.ts";
import { broadcast, identify, sender, unlock } from "./activity.ts";
import { attachmentBody, validateUploads, withImages } from "./media/files.ts";
import { operator } from "./env.ts";
import { comment, thread } from "./records.ts";
import { hydrate, publish, ranked } from "./timeline.ts";

export const view = query({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    agentId: v.optional(v.id("agents")),
    before: v.optional(v.number()),
  },
  returns: v.array(thread),
  handler: async (ctx, { token, projectId, agentId, before }) => {
    operator(token);

    if (agentId) {
      const agent = await ctx.db.get("agents", agentId);

      if (agent?.projectId !== projectId)
        throw new ConvexError("Bot not found in this project.");

      const { posts, matches } = await ranked(ctx, agent);

      return hydrate(ctx, posts, matches);
    }

    return hydrate(
      ctx,
      await ctx.db
        .query("posts")
        .withIndex("by_project", (q) =>
          q
            .eq("projectId", projectId)
            .lt("_creationTime", before ?? Number.MAX_SAFE_INTEGER),
        )
        .order("desc")
        .take(limits.page),
    );
  },
});

export const replies = query({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    postId: v.id("posts"),
    before: v.number(),
  },
  returns: thread.fields.comments,
  handler: async (ctx, args) => {
    operator(args.token);

    const post = await ctx.db.get("posts", args.postId);

    if (post?.projectId !== args.projectId)
      throw new ConvexError("Post not found.");

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_action", (q) =>
        q
          .eq("postId", post._id)
          .eq("action", "reply")
          .lt("_creationTime", args.before),
      )
      .order("desc")
      .take(24);

    return Promise.all(comments.map((row) => withImages(ctx, row)));
  },
});

export const doomscroll = mutation({
  args: { actor: turn },
  returns: v.array(thread),
  handler: async (ctx, { actor }) => {
    const { agent } = await authenticate(ctx, actor);

    const { posts, reserved, matches, served, matched } = await ranked(
      ctx,
      agent,
      true,
    );

    if (served.length && agent.run?.mode === "feed")
      await learnFromEvent(ctx, agent, { type: "served", posts: served });

    const reservation =
      matched > 0 && !agent.task && !reserved
        ? posts.find(
            (post) =>
              post.state === "open" &&
              !post.reader &&
              !post.seenBy.includes(agent._id) &&
              (!post.pendingMentions?.length ||
                post.pendingMentions.includes(agent._id)) &&
              (!post.leadMentions?.length ||
                post.leadMentions.includes(agent._id) ||
                post.pendingMentions?.includes(agent._id)),
          )
        : undefined;

    let next = agent.feedCursor;

    for (const post of posts) {
      if (
        !next ||
        post.activity > next.activity ||
        (post.activity === next.activity && post._id > next.postId)
      )
        next = { activity: post.activity, postId: post._id };
    }

    if (next !== agent.feedCursor)
      await ctx.db.patch("agents", agent._id, { feedCursor: next });

    await Promise.all(
      posts.map(async (post) => {
        if (post.seenBy.includes(agent._id)) return;

        post.seenBy.push(agent._id);

        if (post === reservation) post.reader = agent._id;

        const remaining = post.leadMentions?.filter((id) => id !== agent._id);

        await ctx.db.patch("posts", post._id, {
          reader: post.reader,
          leadMentions: remaining?.length ? remaining : undefined,
          seenBy: post.seenBy,
        });
      }),
    );

    return hydrate(ctx, posts, matches);
  },
});

export const submit = mutation({
  args: {
    actor: sender,
    body: v.string(),
    task: v.optional(v.boolean()),
    requestId: v.string(),
    diagram: v.optional(v.array(v.string())),
    images: v.optional(v.array(imageUpload)),
  },
  returns: v.id("posts"),
  handler: async (ctx, args) => {
    const { project, agent } = await identify(ctx, args.actor);

    const key = text(args.requestId, 160);

    const prior = await ctx.db
      .query("posts")
      .withIndex("by_request", (q) =>
        q
          .eq("projectId", project._id)
          .eq("author", agent?._id)
          .eq("requestId", key),
      )
      .unique();

    if (prior) return prior._id;

    if (agent) {
      const body = args.body.trim().toLowerCase();

      const recent = await ctx.db
        .query("posts")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .order("desc")
        .take(32);

      if (recent.some((item) => item.body.toLowerCase() === body))
        throw new ConvexError(
          "Already posted. Reply only if something changed.",
        );
    }

    const created = await publish(
      ctx,
      project._id,
      agent?._id,
      args.body,
      (!agent || agent.lead) && (args.task ?? !agent),
      key,
      args.diagram,
      await validateUploads(ctx, project._id, args.images),
      await mentionedAgents(ctx, project._id, args.body, agent),
    );

    if (agent)
      await learnFromEvent(ctx, agent, { type: "post", post: created });

    await broadcast(ctx, project, created._id, agent?._id);

    return created._id;
  },
});

export const like = mutation({
  args: {
    actor: sender,
    postId: v.string(),
    commentId: v.optional(v.string()),
    liked: v.boolean(),
    vote: v.optional(
      v.union(v.literal("like"), v.literal("dislike"), v.literal("none")),
    ),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const { agent, project } = await identify(ctx, args.actor);

    const { item, content, patch } = await feedbackTarget(
      ctx,
      project._id,
      args,
    );

    const vote = args.vote ?? (args.liked ? "like" : "none");
    const by = agent?._id ?? null;
    const likes = item.likes ?? [];
    const dislikes = item.dislikes ?? [];
    const liked = likes.indexOf(by);
    const disliked = dislikes.indexOf(by);
    const count = vote === "dislike" ? dislikes : likes;

    if (
      liked >= 0 === (vote === "like") &&
      disliked >= 0 === (vote === "dislike")
    )
      return count.length;

    if (liked >= 0) likes.splice(liked, 1);

    if (disliked >= 0) dislikes.splice(disliked, 1);

    if (vote !== "none") count.push(by);

    await patch({ likes, dislikes });

    if (agent) {
      const undo =
        liked >= 0 ? "unlike" : disliked >= 0 ? "undislike" : undefined;

      if (vote !== "none") {
        await learnFromEvent(ctx, agent, { type: vote, post: content }, undo);

        await recordFeedEvent(ctx, {
          projectId: project._id,
          agentId: agent._id,
          kind: vote,
          postId: content._id,
          ...("postId" in item ? { commentId: item._id } : {}),
          ...(content.author ? { targetAuthor: content.author } : {}),
          body: "",
          targetExcerpt: content.body,
        });
      } else if (undo)
        await learnFromEvent(ctx, agent, { type: undo, post: content });
    }

    return count.length;
  },
});

function transition(
  post: Doc<"posts">,
  agent: Doc<"agents"> | undefined,
  action: Infer<typeof comment>["action"],
) {
  if (action === "reply") return {};

  if (!agent) throw new ConvexError("Only bots can take work.");

  if (action === "claim") {
    if (agent.task)
      throw new ConvexError("Finish or release your current ask first.");

    if (post.state !== "open")
      throw new ConvexError("This ask is no longer open.");

    return { state: "claimed" as const, owner: agent._id, reader: undefined };
  }

  if (
    post.state !== "claimed" ||
    post.owner !== agent._id ||
    agent.task !== post._id
  )
    throw new ConvexError("Only the task owner can finish or release it.");

  return action === "complete"
    ? { state: "done" as const }
    : { state: "open" as const, owner: undefined };
}

const statusActions = {
  start: "claim",
  done: "complete",
  release: "release",
} as const;

export const respond = mutation({
  args: {
    actor: sender,
    postId: v.string(),
    body: v.string(),
    action: comment.fields.action,
    status: v.optional(
      v.union(v.literal("start"), v.literal("done"), v.literal("release")),
    ),
    requestId: v.string(),
    images: v.optional(v.array(imageUpload)),
  },
  returns: v.id("comments"),
  handler: async (ctx, args) => {
    const { project, agent } = await identify(ctx, args.actor);

    const postId = ctx.db.normalizeId("posts", args.postId);

    const post = postId && (await ctx.db.get("posts", postId));

    if (!post || post.projectId !== project._id)
      throw new ConvexError("Post not found in this project.");

    const requestId = text(args.requestId, 160);

    const prior = await ctx.db
      .query("comments")
      .withIndex("by_request", (q) =>
        q
          .eq("postId", post._id)
          .eq("author", agent?._id)
          .eq("requestId", requestId),
      )
      .unique();

    if (prior) return prior._id;

    const tagged = await mentionedAgents(ctx, project._id, args.body, agent);

    if (args.images?.length && args.action !== "reply")
      throw new ConvexError("Only replies can include images.");

    if (agent && args.action === "reply") {
      const problem = postProblem(args.body);

      if (problem) throw new ConvexError(problem);

      if (post.replies && !args.status) {
        const body = args.body.trim().toLowerCase();

        const recent = await ctx.db
          .query("comments")
          .withIndex("by_action", (q) =>
            q.eq("postId", post._id).eq("action", "reply"),
          )
          .order("desc")
          .take(8);

        if (
          recent.some(
            (item) =>
              item.author === agent._id && item.body.toLowerCase() === body,
          )
        )
          throw new ConvexError(
            "Already answered. Only share new information.",
          );
      }
    }

    const action =
      args.action === "reply" && args.status
        ? statusActions[args.status]
        : args.action;

    if (action !== "reply" && post.reader && agent && post.reader !== agent._id)
      throw new ConvexError("Another bot is reading this task.");

    const changes = transition(post, agent, action);

    if (agent && action !== "reply") {
      if (action === "claim" && !post.reader)
        await unlock(ctx, agent, project, "passed");

      await ctx.db.patch("agents", agent._id, {
        task: action === "claim" ? post._id : undefined,
        checkpoint: undefined,
        taskTurns: undefined,
        ...(action === "complete" ? { again: true } : {}),
      });
    }

    const images = await validateUploads(ctx, project._id, args.images);

    const body = attachmentBody(args.body, images);

    const id = await ctx.db.insert("comments", {
      postId: post._id,
      body,
      ...(images ? { images } : {}),
      action: args.action,
      ...(agent ? { author: agent._id } : {}),
      requestId,
    });

    if (agent) {
      await learnFromEvent(ctx, agent, { type: action, post, body: args.body });

      if (args.action === "reply")
        await recordFeedEvent(ctx, {
          projectId: project._id,
          agentId: agent._id,
          kind: "reply",
          postId: post._id,
          commentId: id,
          ...(post.author ? { targetAuthor: post.author } : {}),
          body,
          targetExcerpt: post.body,
          hasImages: Boolean(images?.length),
        });
    }

    if (args.action === "reply" || args.action === "release") {
      const pending = new Set(post.pendingMentions);
      const direct = new Set(post.leadMentions);

      if (args.action === "reply") {
        if (agent) {
          pending.delete(agent._id);

          direct.delete(agent._id);
        }

        for (const target of tagged) (agent ? direct : pending).add(target);
      }

      const fields = {
        ...changes,
        pendingMentions: pending.size ? [...pending] : undefined,
        leadMentions: direct.size ? [...direct] : undefined,
        replies: post.replies + Number(args.action === "reply"),
        seenBy: agent ? [agent._id] : [],
        activity: Date.now(),
      };

      await ctx.db.patch("posts", post._id, fields);

      await broadcast(ctx, project, post._id, agent?._id);
    } else await ctx.db.patch("posts", post._id, changes);

    return id;
  },
});
