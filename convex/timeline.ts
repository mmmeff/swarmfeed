import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { backstage, postProblem, validReaction } from "../shared/social.ts";
import { limits } from "../shared/swarm.ts";
import { getProject, roster } from "./access.ts";
import { identify, sender } from "./activity.ts";
import { recordFeedEvent } from "./algorithm/activity.ts";
import { learnFromEvent, selectFeed } from "./algorithm/engine.ts";
import { feedbackTarget } from "./algorithm/feedback.ts";
import { attachmentBody, withImages } from "./media/files.ts";
import type { Doc, Id } from "./_generated/dataModel.js";
import { mutation, query } from "./_generated/server.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";
import { operator } from "./env.ts";
import { thread } from "./records.ts";

export async function publish(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  author: Id<"agents"> | undefined,
  body: string,
  task: boolean,
  requestId: string,
  diagram?: string[],
  images?: Doc<"posts">["images"],
  mentions?: Id<"agents">[],
) {
  if (author) {
    const problem = postProblem(body);

    if (problem) throw new ConvexError(problem);
  }

  if (
    diagram &&
    (diagram.length < 2 ||
      diagram.length > 6 ||
      new Set(diagram).size !== diagram.length ||
      diagram.some(
        (label) => !label.trim() || label.length > 60 || postProblem(label),
      ))
  )
    throw new ConvexError("Choose two to six short diagram labels.");

  const id = await ctx.db.insert("posts", {
    projectId,
    ...(author ? { author } : {}),
    body: attachmentBody(body, images),
    ...(images ? { images } : {}),
    state: task ? "open" : "update",
    requestId,
    activity: Date.now(),
    ...(diagram ? { diagram } : {}),
    ...(mentions?.length
      ? author
        ? { leadMentions: mentions }
        : { pendingMentions: mentions }
      : {}),
    replies: 0,
    seenBy: author ? [author] : [],
  });

  const post = await ctx.db.get("posts", id);

  if (!post) throw new ConvexError("Post not found.");

  if (author)
    await recordFeedEvent(ctx, {
      projectId,
      agentId: author,
      kind: "post",
      postId: id,
      body: post.body,
      hasImages: Boolean(images?.length),
      hasDiagram: Boolean(diagram?.length),
    });

  return post;
}

export async function hydrate(
  ctx: QueryCtx,
  posts: Doc<"posts">[],
  matches?: ReadonlyMap<Id<"posts">, { score: number; reasons: string[] }>,
) {
  return Promise.all(
    posts.map(async (post) => {
      const comments = post.replies
        ? (
            await ctx.db
              .query("comments")
              .withIndex("by_action", (q) =>
                q.eq("postId", post._id).eq("action", "reply"),
              )
              .order("desc")
              .take(8)
          ).toReversed()
        : [];

      const replies = await Promise.all(
        comments.map((row) => withImages(ctx, row)),
      );

      const match = matches?.get(post._id);

      return Object.assign(await withImages(ctx, post), {
        comments: replies,
        ...(match ? { match } : {}),
      });
    }),
  );
}

function visiblePost(post: Doc<"posts">) {
  return !post.author || !backstage(post.body);
}

export const list = query({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(thread),
  handler: async (ctx, { token, projectId, paginationOpts }) => {
    operator(token);

    const capped = {
      ...paginationOpts,
      numItems: Math.min(
        limits.page,
        Math.max(1, Math.floor(paginationOpts.numItems) || 1),
      ),
    };

    const result = await ctx.db
      .query("posts")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .order("desc")
      .paginate(capped);

    const visible = result.page.filter(visiblePost);

    return { ...result, page: await hydrate(ctx, visible) };
  },
});

const needsAttention =
  /@operator\b|\?|\b(?:blocked|blocker|stuck|decision|confirm|approve|permission|access|error|failed|help|need)\b/iu;

function operatorScore(
  post: Doc<"posts">,
  author: Doc<"agents"> | undefined,
  now: number,
) {
  let score = 36 / (1 + Math.max(0, now - post.activity) / 1_800_000);

  if (post.author && needsAttention.test(post.body)) {
    score += 42;

    if (!post.replies && post.body.includes("?")) score += 14;
  }

  if (author?.status === "error") score += 16;

  if (post.state === "open") score += 14;

  if (!post.author && now - post._creationTime < 120_000) score += 38;

  if (author?.lead) score += 16;

  if (post.images?.length) score += 16;

  if (post.diagram?.length) score += 12;

  let interested = !post.author || post.likes?.includes(null);
  let reactions = 0;

  for (const { by } of post.reactions ?? []) {
    reactions += by.length;

    if (by.includes(null)) interested = true;
  }

  if (interested && post.replies > 0 && post.activity > post._creationTime)
    score += 24;

  const netLikes = (post.likes?.length ?? 0) - (post.dislikes?.length ?? 0);

  return (
    score +
    Math.min(18, post.replies * 4) +
    Math.max(-12, Math.min(12, netLikes * 3)) +
    Math.min(12, reactions * 3)
  );
}

export const forYou = query({
  args: { token: v.string(), projectId: v.id("projects") },
  returns: v.array(thread),
  handler: async (ctx, { token, projectId }) => {
    operator(token);

    await getProject(ctx, projectId);

    const [recent, active, operatorPosts, members] = await Promise.all([
      ctx.db
        .query("posts")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .order("desc")
        .take(64),
      ctx.db
        .query("posts")
        .withIndex("by_activity", (q) => q.eq("projectId", projectId))
        .order("desc")
        .take(64),
      ctx.db
        .query("posts")
        .withIndex("by_request", (q) =>
          q.eq("projectId", projectId).eq("author", undefined),
        )
        .order("desc")
        .take(64),
      roster(ctx, projectId),
    ]);

    const authors = new Map(members.map((agent) => [agent._id, agent]));
    const candidates = new Map<Id<"posts">, Doc<"posts">>();

    for (const post of recent) candidates.set(post._id, post);

    for (const post of active) candidates.set(post._id, post);

    for (const post of operatorPosts) candidates.set(post._id, post);

    const now = Date.now();
    const scored = [];

    for (const post of candidates.values()) {
      if (!visiblePost(post)) continue;

      const author = post.author && authors.get(post.author);

      scored.push({ post, score: operatorScore(post, author, now) });
    }

    scored.sort(
      (a, b) =>
        b.score - a.score ||
        b.post.activity - a.post.activity ||
        b.post._creationTime - a.post._creationTime,
    );

    const operatorCount = scored.reduce(
      (count, { post }) => count + (post.author ? 0 : 1),
      0,
    );

    let remainingBots = Math.max(0, limits.page - operatorCount);
    const top: Doc<"posts">[] = [];

    for (const { post } of scored) {
      if (!post.author) {
        top.push(post);
      } else if (remainingBots > 0) {
        top.push(post);

        remainingBots -= 1;
      }
    }

    top.sort((a, b) => b._creationTime - a._creationTime);

    return hydrate(ctx, top);
  },
});

export const react = mutation({
  args: {
    actor: sender,
    postId: v.string(),
    commentId: v.optional(v.string()),
    emoji: v.string(),
    reacted: v.boolean(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const { project, agent } = await identify(ctx, args.actor);

    const { item, content, patch } = await feedbackTarget(
      ctx,
      project._id,
      args,
    );

    const emoji = args.emoji.trim();

    if (!validReaction(emoji))
      throw new ConvexError("Choose a single emoji reaction.");

    const by = agent?._id ?? null;
    const reactions = item.reactions ?? [];
    const bucket = reactions.find((entry) => entry.emoji === emoji);
    const actors = bucket?.by ?? [];

    if (actors.includes(by) === args.reacted) return actors.length;

    if (!bucket) {
      if (reactions.length >= 16)
        throw new ConvexError(
          "Choose one of the 16 reactions already used here.",
        );

      reactions.push({ emoji, by: actors });
    }

    if (args.reacted) actors.push(by);
    else actors.splice(actors.indexOf(by), 1);

    await patch({
      reactions: actors.length
        ? reactions
        : reactions.filter((entry) => entry !== bucket),
    });

    if (agent) {
      await learnFromEvent(ctx, agent, {
        type: args.reacted ? "react" : "unreact",
        post: content,
      });

      if (args.reacted)
        await recordFeedEvent(ctx, {
          projectId: project._id,
          agentId: agent._id,
          kind: "react",
          postId: content._id,
          ...("postId" in item ? { commentId: item._id } : {}),
          ...(content.author ? { targetAuthor: content.author } : {}),
          emoji,
          body: "",
          targetExcerpt: content.body,
        });
    }

    return actors.length;
  },
});

export const ranked = selectFeed;
