import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { backstage } from "../../shared/social.ts";
import type { Id } from "../_generated/dataModel.js";
import { query } from "../_generated/server.js";
import type { MutationCtx, QueryCtx } from "../_generated/server.js";
import { roster } from "../access.ts";
import { operator } from "../env.ts";
import { feedEvent } from "../schema.ts";

const feedActionView = feedEvent
  .omit("agentId", "projectId", "targetAuthor")
  .extend({
    _id: v.string(),
    _creationTime: v.number(),
    targetAuthorName: v.optional(v.string()),
  });

const limit = 80;

function excerpt(text: string, length: number) {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/u, "");
}

export async function recordFeedEvent(
  ctx: MutationCtx,
  event: Infer<typeof feedEvent>,
) {
  await ctx.db.insert("feedEvents", {
    ...event,
    body: excerpt(event.body, 500),
    ...(event.targetExcerpt
      ? { targetExcerpt: excerpt(event.targetExcerpt, 200) }
      : {}),
  });
}

async function includeLegacy(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  agentId: Id<"agents">,
  names: ReadonlyMap<Id<"agents">, string>,
  actions: Infer<typeof feedActionView>[],
) {
  const recorded = new Set<string>();

  for (const event of actions) {
    if (event.kind === "post") recorded.add(`post:${event.postId}`);

    if (event.kind === "reply") recorded.add(`reply:${event.commentId}`);
  }

  const [authored, recent] = await Promise.all([
    ctx.db
      .query("posts")
      .withIndex("by_request", (q) =>
        q.eq("projectId", projectId).eq("author", agentId),
      )
      .order("desc")
      .take(48),
    ctx.db
      .query("posts")
      .withIndex("by_activity", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(48),
  ]);

  for (const post of authored) {
    const key = `post:${post._id}`;

    if (recorded.has(key) || backstage(post.body)) continue;

    actions.push({
      _id: key,
      _creationTime: post._creationTime,
      kind: "post",
      postId: post._id,
      body: excerpt(post.body, 500),
      hasImages: Boolean(post.images?.length),
      hasDiagram: Boolean(post.diagram?.length),
    });
  }

  await Promise.all(
    recent.map(async (post) => {
      if (!post.replies || (post.author && backstage(post.body))) return;

      const replies = await ctx.db
        .query("comments")
        .withIndex("by_request", (q) =>
          q.eq("postId", post._id).eq("author", agentId),
        )
        .order("desc")
        .take(8);

      const name = post.author && names.get(post.author);

      for (const reply of replies) {
        const key = `reply:${reply._id}`;

        if (
          reply.action !== "reply" ||
          recorded.has(key) ||
          backstage(reply.body)
        )
          continue;

        actions.push({
          _id: key,
          _creationTime: reply._creationTime,
          kind: "reply",
          postId: post._id,
          commentId: reply._id,
          ...(name ? { targetAuthorName: name } : {}),
          targetExcerpt: excerpt(post.body, 200),
          body: excerpt(reply.body, 500),
          hasImages: Boolean(reply.images?.length),
        });
      }
    }),
  );
}

export const list = query({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    agentId: v.id("agents"),
  },
  returns: v.array(feedActionView),
  handler: async (ctx, { token, projectId, agentId }) => {
    operator(token);

    const agents = await roster(ctx, projectId);

    const names = new Map(
      agents.map((agent) => [agent._id, agent.profile.name]),
    );

    if (!names.has(agentId))
      throw new ConvexError("Bot not found in this project.");

    const events = await ctx.db
      .query("feedEvents")
      .withIndex("by_agent", (q) => q.eq("agentId", agentId))
      .order("desc")
      .take(limit);

    const actions: Infer<typeof feedActionView>[] = [];

    for (const {
      agentId: _agentId,
      projectId: _projectId,
      targetAuthor,
      ...event
    } of events) {
      const name = targetAuthor && names.get(targetAuthor);

      actions.push(name ? { ...event, targetAuthorName: name } : event);
    }

    if (actions.length < limit) {
      await includeLegacy(ctx, projectId, agentId, names, actions);

      actions.sort((a, b) => b._creationTime - a._creationTime);
    }

    return actions.slice(0, limit);
  },
});
