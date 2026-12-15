import { limits } from "../../shared/swarm.ts";
import type { Doc, Id } from "../_generated/dataModel.js";
import type { QueryCtx } from "../_generated/server.js";

export async function messagesFor(
  ctx: QueryCtx,
  agent: Doc<"agents">,
  pending?: boolean,
  before = Number.MAX_SAFE_INTEGER,
) {
  const limit = pending === undefined ? 50 : pending ? limits.batch : 12;
  const order = pending ? "asc" : "desc";
  const table = ctx.db.query("messages");

  const assigned =
    pending === undefined
      ? table.withIndex("by_agent", (q) =>
          q.eq("agentId", agent._id).lt("_creationTime", before),
        )
      : table.withIndex("by_agent_pending", (q) =>
          q.eq("agentId", agent._id).eq("pending", pending),
        );

  const current = assigned.order(order).take(limit);

  if (!agent.lead) return current;

  const legacy =
    pending === undefined
      ? table.withIndex("by_project", (q) =>
          q
            .eq("projectId", agent.projectId)
            .eq("agentId", undefined)
            .lt("_creationTime", before),
        )
      : table.withIndex("by_pending", (q) =>
          q
            .eq("projectId", agent.projectId)
            .eq("pending", pending)
            .eq("agentId", undefined),
        );

  const [rows, older] = await Promise.all([
    current,
    legacy.order(order).take(limit),
  ]);

  if (!older.length) return rows;

  rows.push(...older);

  rows.sort((a, b) =>
    pending
      ? a._creationTime - b._creationTime
      : b._creationTime - a._creationTime,
  );

  return rows.slice(0, limit);
}

export async function priorMessage(
  ctx: QueryCtx,
  agent: Doc<"agents">,
  requestId: string,
) {
  function lookup(agentId: Id<"agents"> | undefined) {
    return ctx.db
      .query("messages")
      .withIndex("by_request", (q) =>
        q
          .eq("projectId", agent.projectId)
          .eq("requestId", requestId)
          .eq("agentId", agentId),
      )
      .unique();
  }

  const prior = await lookup(agent._id);

  return prior || !agent.lead ? prior : lookup(undefined);
}
