import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel.js";
import type { MutationCtx } from "../_generated/server.js";

type Feedback = Pick<Doc<"posts">, "likes" | "dislikes" | "reactions">;

export async function feedbackTarget(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  { postId, commentId }: { postId: string; commentId?: string },
) {
  const id = ctx.db.normalizeId("posts", postId);

  const post = id && (await ctx.db.get("posts", id));

  if (!post || post.projectId !== projectId)
    throw new ConvexError("Post not found in this project.");

  if (commentId === undefined)
    return {
      item: post,
      content: post,
      patch: (fields: Feedback) => ctx.db.patch("posts", post._id, fields),
    };

  const replyId = ctx.db.normalizeId("comments", commentId);

  const reply = replyId && (await ctx.db.get("comments", replyId));

  if (!reply || reply.postId !== post._id || reply.action !== "reply")
    throw new ConvexError("Reply not found on this post.");

  return {
    item: reply,
    content: {
      _id: post._id,
      body: reply.body,
      ...(reply.author ? { author: reply.author } : {}),
    },
    patch: (fields: Feedback) => ctx.db.patch("comments", reply._id, fields),
  };
}
