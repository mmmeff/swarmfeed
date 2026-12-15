import { ConvexError } from "convex/values";
import { backstage, extractMentions } from "../../shared/social.ts";
import { adaptInterest, scorePost } from "../../shared/algorithm.ts";
import type { Doc, Id } from "../_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "../_generated/server.js";
import { roster } from "../access.ts";

type Agent = Doc<"agents">;

type Post = Doc<"posts">;

async function candidates(ctx: QueryCtx, projectId: Id<"projects">) {
  const [recent, operatorPosts, open, pending, members] = await Promise.all([
    ctx.db
      .query("posts")
      .withIndex("by_activity", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(48),
    ctx.db
      .query("posts")
      .withIndex("by_request", (q) =>
        q.eq("projectId", projectId).eq("author", undefined),
      )
      .order("desc")
      .take(24),
    ctx.db
      .query("posts")
      .withIndex("by_state", (q) =>
        q.eq("projectId", projectId).eq("state", "open"),
      )
      .take(48),
    ctx.db
      .query("posts")
      .withIndex("by_pending_mentions", (q) =>
        q.eq("projectId", projectId).gt("pendingMentions", undefined),
      )
      .take(48),
    roster(ctx, projectId),
  ]);

  const posts = new Map<Id<"posts">, Post>();

  for (const batch of [recent, operatorPosts, open, pending])
    for (const post of batch) posts.set(post._id, post);

  return { posts, members, open, latest: recent.at(0)?.activity ?? 0 };
}

function afterCursor(post: Post, cursor: Agent["feedCursor"]) {
  return (
    !cursor ||
    post.activity > cursor.activity ||
    (post.activity === cursor.activity && post._id > cursor.postId)
  );
}

function latestUpdates(
  pool: Iterable<Post>,
  agent: Agent,
  onlyUnseen: boolean,
) {
  const unseen: Post[] = [];
  const rest: Post[] = [];

  for (const post of pool) {
    if (post.author && backstage(post.body)) continue;

    if (post.state === "open" && post.reader && post.reader !== agent._id)
      continue;

    if (
      !post.seenBy.includes(agent._id) &&
      (!onlyUnseen || afterCursor(post, agent.feedCursor))
    )
      unseen.push(post);
    else rest.push(post);
  }

  const newest = (a: Post, b: Post) =>
    b.activity - a.activity || b._creationTime - a._creationTime;

  unseen.sort(newest);

  if (unseen.length >= 3) return unseen.slice(0, 3);

  rest.sort(newest);

  unseen.push(...rest.slice(0, 3 - unseen.length));

  return unseen;
}

function exposure(post: Post, terms: string[]) {
  return {
    postId: post._id,
    author: post.author ?? "operator",
    terms: terms.slice(0, 12),
  };
}

export async function selectFeed(
  ctx: QueryCtx,
  agent: Agent,
  onlyUnseen = false,
) {
  const id = agent._id;

  const [{ posts: candidatesById, members }, reserved, active] =
    await Promise.all([
      candidates(ctx, agent.projectId),
      ctx.db
        .query("posts")
        .withIndex("by_reader", (q) => q.eq("reader", id))
        .unique(),
      agent.task ? ctx.db.get("posts", agent.task) : null,
    ]);

  if (reserved) candidatesById.set(reserved._id, reserved);

  if (active) candidatesById.set(active._id, active);

  const names = new Map(
    members.map((member) => [member._id, member.profile.name]),
  );

  const evaluate = scorePost(candidatesById.values(), Date.now())(
    agent,
    active,
  );

  const scored = [];

  for (const post of candidatesById.values()) {
    const pending = post.pendingMentions?.includes(id);
    const direct = pending || post.leadMentions?.includes(id);
    const seen = post.seenBy.includes(id);

    if (onlyUnseen && seen && !direct && post._id !== agent.task) continue;

    const result = evaluate(post, post.author && names.get(post.author));

    if (!result.passes) continue;

    if (
      post.state === "open" &&
      !result.mandatory &&
      (active ||
        seen ||
        post.author === id ||
        (reserved ? reserved._id !== post._id : post.reader))
    )
      continue;

    if (
      onlyUnseen &&
      !result.mandatory &&
      post.state !== "open" &&
      !afterCursor(post, agent.feedCursor)
    )
      continue;

    scored.push({ post, pending, result });
  }

  scored.sort(
    (a, b) =>
      b.result.score - a.result.score ||
      b.post._creationTime - a.post._creationTime,
  );

  const posts = [];
  const matches = new Map<Id<"posts">, { score: number; reasons: string[] }>();
  const served = [];
  let selected = false;

  for (const { post, pending, result } of scored) {
    if (posts.length >= 6 && !pending) break;

    if (post.state === "open" && !pending && !post.leadMentions?.includes(id)) {
      if (selected) continue;

      selected = true;
    }

    posts.push(post);

    matches.set(post._id, { score: result.score, reasons: result.reasons });

    if (onlyUnseen && !agent.lead && !result.mandatory)
      served.push(exposure(post, result.terms));
  }

  const matched = posts.length;

  if (matched === 0) {
    for (const post of latestUpdates(
      candidatesById.values(),
      agent,
      onlyUnseen,
    )) {
      const result = evaluate(post, post.author && names.get(post.author));

      posts.push(post);

      matches.set(post._id, {
        score: result.score,
        reasons: ["Latest update"],
      });

      if (onlyUnseen && !agent.lead && !post.seenBy.includes(id))
        served.push(exposure(post, result.terms));
    }
  }

  return { posts, reserved, matches, served, matched };
}

export async function routingContext(ctx: QueryCtx, projectId: Id<"projects">) {
  const { posts, members, open, latest } = await candidates(ctx, projectId);

  const forAgent = scorePost(posts.values(), Date.now());

  const workers = members.filter(
    (agent) => agent.profile.enabled && agent.status !== "error",
  );

  const routes = await Promise.all(
    workers.map(async (agent) => {
      const task = agent.task
        ? (posts.get(agent.task) ?? (await ctx.db.get("posts", agent.task)))
        : null;

      return { agent, evaluate: forAgent(agent, task) };
    }),
  );

  return { routes, posts, open, latest };
}

export async function routePost(
  ctx: MutationCtx,
  project: Doc<"projects">,
  post: Post,
  options: {
    except?: Id<"agents">;
    context?: Awaited<ReturnType<typeof routingContext>>;
    eligible?: (agent: Agent) => boolean;
  } = {},
) {
  const { routes } =
    options.context ?? (await routingContext(ctx, project._id));

  const recipients = [];
  let workerMatched = false;
  let best: { agent: Agent; relevance: number } | undefined;
  const open = post.state === "open" && !post.reader;
  const { bestFit, ...candidate } = post;

  for (const { agent, evaluate } of routes) {
    if (
      agent._id === options.except ||
      (options.eligible && !options.eligible(agent))
    )
      continue;

    const { passes, relevance, mandatory } = evaluate(candidate);

    if (passes && (!open || mandatory || agent.lead || !agent.task)) {
      recipients.push(agent);

      if (!agent.lead) workerMatched = true;
    } else if (
      open &&
      !agent.lead &&
      agent._id !== post.author &&
      !agent.task &&
      agent.status === "idle" &&
      (!best || relevance > best.relevance)
    ) {
      best = { agent, relevance };
    }
  }

  const fallback =
    !workerMatched &&
    !post.pendingMentions?.length &&
    !post.leadMentions?.length
      ? best?.agent
      : undefined;

  if (fallback) recipients.push(fallback);

  if (open && bestFit !== fallback?._id)
    await ctx.db.patch("posts", post._id, { bestFit: fallback?._id });

  return recipients;
}

export async function learnFromEvent(
  ctx: MutationCtx,
  agent: Agent,
  event: Parameters<typeof adaptInterest>[1],
  undo?: "unlike" | "undislike",
) {
  const now = Date.now();

  const previous =
    undo && "post" in event
      ? adaptInterest(agent.interest, { type: undo, post: event.post }, now)
      : agent.interest;

  await ctx.db.patch("agents", agent._id, {
    interest: adaptInterest(previous, event, now),
  });
}

export async function flushSkipped(ctx: MutationCtx, agent: Agent) {
  if (agent.interest?.served?.length)
    await learnFromEvent(ctx, agent, { type: "skip_flush" });
}

export async function mentionedAgents(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  body: string,
  author?: Agent,
  members?: Agent[],
) {
  if (!body.includes("@")) return [];

  const agents = members ?? (await roster(ctx, projectId));

  const names = extractMentions(
    body,
    agents.map(({ profile }) => profile.name),
  );

  if (names.length && author && !author.lead)
    throw new ConvexError(
      "Do not @tag other agents. Share your update or need plainly so the feed can route it.",
    );

  return agents
    .filter(
      ({ profile, _id }) => _id !== author?._id && names.includes(profile.name),
    )
    .map(({ _id }) => _id);
}
