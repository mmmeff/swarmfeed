import type { Infer } from "convex/values";
import type { entry, phase } from "../../shared/transcript.ts";
import type { Doc, Id } from "../_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "../_generated/server.js";

export function lastEntry(ctx: QueryCtx, agentId: Id<"agents">) {
  return ctx.db
    .query("transcript")
    .withIndex("by_agent_number", (q) => q.eq("agentId", agentId))
    .order("desc")
    .first();
}

export async function workCheckpoint(ctx: QueryCtx, runId: Id<"transcript">) {
  const rows = await ctx.db
    .query("transcript")
    .withIndex("by_run_number", (q) => q.eq("runId", runId))
    .order("desc")
    .take(12);

  const recent = [];

  for (let row = rows.pop(); row; row = rows.pop()) {
    if (row.state === "running" || row.state === "cancelled") continue;

    if (row.kind === "assistant") recent.push({ note: row.body.slice(-1000) });
    else if (row.kind === "tool" && !row.name?.endsWith("doomscroll"))
      recent.push({
        tool: row.name,
        input: row.input?.slice(0, 400),
        state: row.state,
        exitCode: row.exitCode,
        output: row.body.slice(-600),
      });
  }

  return JSON.stringify(recent);
}

export function indexFields(
  item: Pick<
    Infer<typeof entry>,
    "kind" | "name" | "input" | "body" | "images"
  >,
) {
  const fields =
    item.kind === "start"
      ? [item.body, item.name]
      : [item.name, item.input, item.body];

  if (item.images) for (const image of item.images) fields.push(image.name);

  return { searchable: fields.filter(Boolean).join("\n") };
}

export async function writeEntry(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  data: Pick<Infer<typeof entry>, "kind" | "body" | "state"> &
    Partial<
      Pick<
        Infer<typeof entry>,
        | "key"
        | "revision"
        | "name"
        | "input"
        | "messageId"
        | "at"
        | "runId"
        | "images"
      >
    >,
  number?: number,
) {
  const position =
    number ?? ((await lastEntry(ctx, agent._id))?.number ?? 0) + 1;

  const now = Date.now();

  return ctx.db.insert("transcript", {
    projectId: agent.projectId,
    agentId: agent._id,
    number: position,
    key: crypto.randomUUID(),
    at: now,
    updated: now,
    revision: 0,
    ...data,
    ...indexFields(data),
  });
}

export async function endTurn(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  state: Exclude<Infer<typeof phase>, "running">,
  body: string,
  start = agent.run?.streamId,
) {
  if (!start) return;

  const now = Date.now();

  await ctx.db.patch("transcript", start, { state, updated: now });

  await writeEntry(ctx, agent, {
    kind: state === "failed" ? "error" : "end",
    body,
    state,
    runId: start,
  });
}
