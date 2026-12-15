import { v } from "convex/values";
import { imageRef, imageView } from "../shared/media.ts";
import { bot, project } from "../shared/swarm.ts";

export const publicBot = v.object({
  _id: v.id("agents"),
  ...bot.fields,
  activity: v.string(),
});

export const publicProject = v.object({
  _id: v.id("projects"),
  _creationTime: v.number(),
  ...project.fields,
});

const participants = v.array(v.union(v.id("agents"), v.null()));

const feedback = {
  likes: v.optional(participants),
  dislikes: v.optional(participants),
  reactions: v.optional(
    v.array(v.object({ emoji: v.string(), by: participants })),
  ),
};

export const comment = v.object({
  ...feedback,
  author: v.optional(v.id("agents")),
  body: v.string(),
  images: v.optional(v.array(imageRef)),
  action: v.union(
    v.literal("reply"),
    v.literal("claim"),
    v.literal("complete"),
    v.literal("release"),
  ),
  requestId: v.string(),
  postId: v.id("posts"),
});

export const post = v.object({
  projectId: v.id("projects"),
  author: v.optional(v.id("agents")),
  body: v.string(),
  images: v.optional(v.array(imageRef)),
  requestId: v.string(),
  state: v.union(
    v.literal("update"),
    v.literal("open"),
    v.literal("claimed"),
    v.literal("done"),
  ),
  owner: v.optional(v.id("agents")),
  reader: v.optional(v.id("agents")),
  pendingMentions: v.optional(v.array(v.id("agents"))),
  leadMentions: v.optional(v.array(v.id("agents"))),
  bestFit: v.optional(v.id("agents")),
  seenBy: v.array(v.id("agents")),
  activity: v.number(),
  replies: v.number(),
  ...feedback,
  diagram: v.optional(v.array(v.string())),
});

export const thread = v.object({
  _id: v.id("posts"),
  _creationTime: v.number(),
  ...post.fields,
  match: v.optional(
    v.object({ score: v.number(), reasons: v.array(v.string()) }),
  ),
  images: v.optional(v.array(imageView)),
  comments: v.array(
    v.object({
      _id: v.id("comments"),
      _creationTime: v.number(),
      ...comment.fields,
      images: v.optional(v.array(imageView)),
    }),
  ),
});

export const message = v.object({
  logged: v.optional(v.boolean()),
  projectId: v.id("projects"),
  agentId: v.optional(v.id("agents")),
  body: v.string(),
  images: v.optional(v.array(imageRef)),
  requestId: v.string(),
  fromLead: v.boolean(),
  pending: v.boolean(),
  runId: v.optional(v.id("transcript")),
});
