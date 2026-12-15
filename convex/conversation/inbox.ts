import { ConvexError } from "convex/values";
import type { Infer } from "convex/values";
import { imageLimits } from "../../shared/media.ts";
import { limits } from "../../shared/swarm.ts";
import type { turn } from "../../shared/swarm.ts";
import type { Doc } from "../_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "../_generated/server.js";
import { authenticate } from "../access.ts";
import { endTurn } from "./journal.ts";
import { messagesFor } from "./messages.ts";

export async function conversation(ctx: QueryCtx, actor: Infer<typeof turn>) {
  const { agent, project } = await authenticate(ctx, actor, "chat");

  const dialog = agent.dialog;

  if (!dialog) throw new ConvexError("Conversation expired.");

  return { agent, project, dialog };
}

export async function inbox(ctx: QueryCtx, agent: Doc<"agents">) {
  const [pending, reports] = await Promise.all([
    messagesFor(ctx, agent, true),
    ctx.db
      .query("threads")
      .withIndex("by_report", (q) =>
        q.eq("agentId", agent._id).eq("report", true),
      )
      .take(limits.threads),
  ]);

  let count = 0;

  for (const [index, message] of pending.entries()) {
    count += message.images?.length ?? 0;

    if (count > imageLimits.maxCount) {
      pending.length = index;

      break;
    }
  }

  return { pending, reports };
}

export async function wakeChat(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  incoming = false,
) {
  if (agent.chatRetry?.after !== undefined) return;

  const { dialog } = agent;

  if (dialog) {
    if (
      !incoming ||
      dialog.delegated ||
      dialog.sent ||
      dialog.messages.length >= limits.batch
    )
      return;

    await endTurn(
      ctx,
      agent,
      "cancelled",
      "New messages arrived",
      dialog.streamId,
    );
  }

  await ctx.db.patch("agents", agent._id, {
    inbox: "queued",
    dialog: undefined,
    chatError: undefined,
  });
}

export async function acknowledge(
  ctx: MutationCtx,
  dialog: NonNullable<Doc<"agents">["dialog"]>,
) {
  await Promise.all(
    dialog.messages.map((id) =>
      ctx.db.patch("messages", id, { pending: false }),
    ),
  );

  await Promise.all(
    dialog.reports.map((id) => ctx.db.patch("threads", id, { report: false })),
  );
}

export async function finishChat(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  error?: string,
  spend = agent.spend,
) {
  const { dialog } = agent;

  if (!dialog) return;

  const failure = dialog.closed
    ? undefined
    : (error ??
      (dialog.messages.length && !dialog.sent
        ? "No reply was sent. Retry the conversation."
        : undefined));

  if (!failure && !dialog.closed) await acknowledge(ctx, dialog);

  await endTurn(
    ctx,
    agent,
    failure ? "failed" : "done",
    failure ?? "Conversation complete",
    dialog.streamId,
  );

  const { pending, reports } = await inbox(ctx, agent);

  const more =
    pending.some((message) => !dialog.messages.includes(message._id)) ||
    reports.some((thread) => !dialog.reports.includes(thread._id));

  const queued =
    more || (!failure && (pending.length > 0 || reports.length > 0));

  await ctx.db.patch("agents", agent._id, {
    spend,
    chatRetry: undefined,
    dialog: undefined,
    inbox: queued ? "queued" : failure ? "error" : undefined,
    chatError: queued ? undefined : failure,
  });
}

export async function resetConversation(
  ctx: MutationCtx,
  agent: Doc<"agents">,
  running: boolean,
  reason: string,
) {
  if (agent.dialog)
    await endTurn(ctx, agent, "cancelled", reason, agent.dialog.streamId);

  const queued = running && !agent.chatRetry?.id && (await inbox(ctx, agent));

  await ctx.db.patch("agents", agent._id, {
    dialog: undefined,
    chatError: undefined,
    inbox:
      queued && (queued.pending.length || queued.reports.length)
        ? "queued"
        : undefined,
  });
}
