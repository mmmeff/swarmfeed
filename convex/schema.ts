import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { interestProfile } from "../shared/algorithm.ts";
import { catalog, defaults } from "../shared/harness.ts";
import { connection } from "../shared/providers.ts";
import { inventory, resource } from "../shared/settings.ts";
import { bot, project } from "../shared/swarm.ts";
import { entry } from "../shared/transcript.ts";
import { comment, message, post } from "./records.ts";

export const feedEvent = v.object({
  projectId: v.id("projects"),
  agentId: v.id("agents"),
  kind: v.union(
    v.literal("post"),
    v.literal("reply"),
    v.literal("react"),
    v.literal("like"),
    v.literal("dislike"),
  ),
  postId: v.id("posts"),
  commentId: v.optional(v.id("comments")),
  targetAuthor: v.optional(v.id("agents")),
  emoji: v.optional(v.string()),
  body: v.string(),
  targetExcerpt: v.optional(v.string()),
  hasImages: v.optional(v.boolean()),
  hasDiagram: v.optional(v.boolean()),
});

export default defineSchema({
  imageOwners: defineTable({
    projectId: v.id("projects"),
    storageId: v.id("_storage"),
  }).index("by_storage", ["storageId"]),
  transcript: defineTable({ ...entry.fields, searchable: v.string() })
    .index("by_project", ["projectId"])
    .index("by_agent_number", ["agentId", "number"])
    .index("by_agent_kind", ["agentId", "kind", "number"])
    .index("by_agent_state", ["agentId", "state", "number"])
    .index("by_run_part", ["runId", "key"])
    .index("by_run_number", ["runId", "number"])
    .index("by_run_state", ["runId", "state"])
    .searchIndex("body_search", {
      searchField: "searchable",
      filterFields: ["agentId", "projectId", "kind", "state"],
    }),
  threads: defineTable({
    agentId: v.id("agents"),
    requestId: v.string(),
    instruction: v.string(),
    summary: v.optional(v.string()),
    state: v.union(
      v.literal("queued"),
      v.literal("running"),
      v.literal("done"),
      v.literal("failed"),
      v.literal("cancelled"),
    ),
    report: v.boolean(),
    updated: v.number(),
    parentId: v.optional(v.id("threads")),
    streamId: v.optional(v.id("transcript")),
  })
    .index("by_state", ["agentId", "state"])
    .index("by_report", ["agentId", "report"])
    .index("by_updated", ["agentId", "updated"])
    .index("by_request", ["agentId", "requestId"]),
  connections: defineTable(connection).index("by_connection", ["id"]),
  settings: defineTable({
    catalog,
    harness: v.optional(defaults),
    source: v.optional(inventory),
    changes: v.optional(
      v.array(
        v.object({ key: v.string(), value: v.union(resource, v.null()) }),
      ),
    ),
    preferred: v.optional(v.string()),
  }),
  projects: defineTable({
    ...project.fields,
    patrolId: v.optional(v.id("_scheduled_functions")),
  }).index("by_directory", ["directory"]),
  agents: defineTable({
    ...bot.fields,
    interest: v.optional(interestProfile),
    again: v.boolean(),
    taskTurns: v.optional(v.number()),
    checkpoint: v.optional(v.string()),
    retryCount: v.optional(v.number()),
    retryAfter: v.optional(v.number()),
    retryId: v.optional(v.id("_scheduled_functions")),
    retryThreadId: v.optional(v.id("threads")),
    chatRetry: v.optional(
      v.object({
        count: v.number(),
        after: v.optional(v.number()),
        id: v.optional(v.id("_scheduled_functions")),
      }),
    ),
    lastStarted: v.optional(v.number()),
    feedCursor: v.optional(
      v.object({
        activity: v.number(),
        postId: v.id("posts"),
      }),
    ),
    dialog: v.optional(
      v.object({
        mode: v.literal("chat"),
        key: v.string(),
        until: v.number(),
        streamId: v.id("transcript"),
        messages: v.array(v.id("messages")),
        reports: v.array(v.id("threads")),
        sent: v.boolean(),
        delegated: v.boolean(),
        closed: v.boolean(),
      }),
    ),
    run: v.optional(
      v.object({
        key: v.string(),
        until: v.number(),
        streamId: v.optional(v.id("transcript")),
        mode: v.union(
          v.literal("kickoff"),
          v.literal("chat"),
          v.literal("feed"),
          v.literal("thread"),
        ),
        messages: v.array(v.id("messages")),
        threadId: v.optional(v.id("threads")),
        activity: v.optional(v.string()),
      }),
    ),
  })
    .index("by_project", ["projectId"])
    .index("by_lead", ["lead"])
    .index("by_inbox", ["inbox"])
    .index("by_status", ["status", "lastStarted"]),
  feedEvents: defineTable(feedEvent)
    .index("by_agent", ["agentId"])
    .index("by_project", ["projectId"]),
  posts: defineTable(post)
    .index("by_pending_mentions", ["projectId", "pendingMentions"])
    .index("by_activity", ["projectId", "activity"])
    .index("by_project", ["projectId"])
    .index("by_state", ["projectId", "state"])
    .index("by_reader", ["reader"])
    .index("by_request", ["projectId", "author", "requestId"]),
  comments: defineTable(comment)
    .index("by_post", ["postId"])
    .index("by_action", ["postId", "action"])
    .index("by_request", ["postId", "author", "requestId"]),
  messages: defineTable(message)
    .index("by_logged", ["logged"])
    .index("by_agent", ["agentId"])
    .index("by_agent_pending", ["agentId", "pending"])
    .index("by_project", ["projectId", "agentId"])
    .index("by_pending", ["projectId", "pending", "agentId"])
    .index("by_request", ["projectId", "requestId", "agentId"]),
});
