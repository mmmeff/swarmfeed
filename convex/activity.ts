import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { turn } from "../shared/swarm.ts";
import type { Doc, Id } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { authenticate, getProject } from "./access.ts";
import { routePost, routingContext } from "./algorithm/engine.ts";
import { operator } from "./env.ts";

export const sender = v.union(
  turn,
  v.object({ token: v.string(), projectId: v.id("projects") }),
);

export async function identify(ctx: MutationCtx, actor: Infer<typeof sender>) {
  if ("token" in actor) {
    operator(actor.token);

    return {
      project: await getProject(ctx, actor.projectId),
      agent: undefined,
    };
  }

  const identity = await authenticate(ctx, actor);

  if (!identity.project.launched)
    throw new ConvexError("Launch the swarm first.");

  return identity;
}

export async function wake(ctx: MutationCtx, agent: Doc<"agents">) {
  if (
    !agent.profile.enabled ||
    agent.retryAfter !== undefined ||
    agent.status === "error" ||
    agent.status === "queued"
  )
    return;

  await ctx.db.patch(
    "agents",
    agent._id,
    agent.run ? { again: true } : { status: "queued" },
  );
}

export async function broadcast(
  ctx: MutationCtx,
  project: Doc<"projects">,
  postId: Id<"posts">,
  except?: Id<"agents">,
) {
  if (!project.running || !project.launched) return;

  const context = await routingContext(ctx, project._id);

  const post = context.posts.get(postId) ?? (await ctx.db.get("posts", postId));

  if (!post || post.projectId !== project._id)
    throw new ConvexError("Post not found in this project.");

  const agents = await routePost(ctx, project, post, {
    context,
    ...(except ? { except } : {}),
  });

  await Promise.all(agents.map((agent) => wake(ctx, agent)));
}

export async function unlock(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  project: Doc<"projects">,
  outcome: "interrupted" | "passed" = "interrupted",
) {
  const post = await ctx.db
    .query("posts")
    .withIndex("by_reader", (q) => q.eq("reader", agent._id))
    .unique();

  if (!post) return false;

  await ctx.db.patch("posts", post._id, {
    reader: undefined,
    ...(outcome === "interrupted"
      ? { seenBy: post.seenBy.filter((id) => id !== agent._id) }
      : {}),
  });

  if (!project.running) return true;

  delete post.reader;

  const agents = await routePost(ctx, project, post, {
    except: agent._id,
    eligible: (other) =>
      other.status === "idle" &&
      !other.task &&
      other._id !== post.author &&
      !post.seenBy.includes(other._id),
  });

  await Promise.all(agents.map((other) => wake(ctx, other)));

  return true;
}

export async function release(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  project: Doc<"projects">,
) {
  if (!agent.task) return;

  const post = await ctx.db.get("posts", agent.task);

  if (!post || post.owner !== agent._id) return;

  const fields = {
    owner: undefined,
    state: "open" as const,
    activity: Date.now(),
    seenBy: [agent._id],
  };

  await ctx.db.patch("posts", post._id, fields);

  await ctx.db.patch("agents", agent._id, {
    task: undefined,
    checkpoint: undefined,
    taskTurns: undefined,
  });

  await broadcast(ctx, project, post._id, agent._id);
}
