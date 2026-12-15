import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { limits } from "../shared/swarm.ts";
import type { profile } from "../shared/swarm.ts";
import type { Doc } from "./_generated/dataModel.js";
import { mutation } from "./_generated/server.js";
import type { MutationCtx } from "./_generated/server.js";
import { getProject, options, roster, text } from "./access.ts";
import { release, unlock } from "./activity.ts";
import { checkSelection, configured } from "./harness.ts";
import { endTurn } from "./conversation/journal.ts";
import { resetConversation, wakeChat } from "./conversation/inbox.ts";
import { cancelRecovery } from "./conversation/recovery.ts";
import { operator } from "./env.ts";

export async function saveBot(
  ctx: MutationCtx,
  project: Doc<"projects">,
  input: Infer<typeof profile>,
  source: "operator" | "orchestrator" | "create",
  id?: string,
  batch?: {
    bots: Doc<"agents">[];
    allowed: Awaited<ReturnType<typeof options>>;
  },
) {
  const bots = batch?.bots ?? (await roster(ctx, project._id));

  const current = bots.find((bot) => bot._id === id);

  if (id !== undefined && !current)
    throw new ConvexError("Bot not found in this project.");

  if (
    source === "orchestrator" &&
    (current?.lead || current?.managedByOperator)
  )
    throw new ConvexError("Only the operator can change this bot.");

  const lead = source === "create" || current?.lead === true;

  if (lead && !input.enabled)
    throw new ConvexError("Pause the project to stop its orchestrator.");

  const name = text(input.name, 32);

  if (!/^[a-z][a-z0-9_-]*$/iu.test(name) || name.toLowerCase() === "operator")
    throw new ConvexError(
      "Choose a handle starting with a letter. Use letters, numbers, _ or -.",
    );

  if (
    bots.some(
      (bot) =>
        bot._id !== id && bot.profile.name.toLowerCase() === name.toLowerCase(),
    )
  )
    throw new ConvexError(`@${name} already belongs to this swarm.`);

  const allowed = batch?.allowed ?? (await options(ctx));

  const defaults = configured(allowed);

  checkSelection(
    lead ? defaults.orchestrator : defaults.agent,
    input,
    allowed.models,
  );

  const selected =
    input.skills === undefined ? current?.profile.skills : input.skills;

  if (
    selected?.some((skill) => !allowed.skills.includes(skill)) ||
    !input.integrations.every((item) => allowed.integrations.includes(item))
  )
    throw new ConvexError(
      "Choose a model, skills and integrations from this host's settings.",
    );

  const profile = {
    ...input,
    name,
    persona: text(input.persona, 2000),
    skills: selected ? [...new Set(selected)] : null,
    integrations: [...new Set(input.integrations)],
  };

  const active =
    project.running && (lead || project.launched) && profile.enabled;

  const fields = {
    profile,
    lead,
    managedByOperator: source !== "orchestrator",
    projectId: project._id,
    again: false,
    status: active ? ("queued" as const) : ("idle" as const),
  };

  if (!current) {
    if (bots.length >= limits.agents)
      throw new ConvexError(`A swarm can have up to ${limits.agents} bots.`);

    return ctx.db.insert("agents", fields);
  }

  const reason = profile.enabled ? "Bot settings changed" : "Bot disabled";

  await endTurn(ctx, current, "cancelled", reason);

  const { chatRetry: _chatRetry, ...ready } = current;

  await resetConversation(
    ctx,
    ready,
    project.running && profile.enabled,
    reason,
  );

  await unlock(ctx, current, project);

  if (!profile.enabled) await release(ctx, current, project);

  await ctx.db.patch("agents", current._id, {
    ...fields,
    ...(await cancelRecovery(ctx, current)),
    ...(current.profile.persona !== profile.persona
      ? { interest: undefined }
      : {}),
    run: undefined,
    error: undefined,
  });

  return current._id;
}

export const resume = mutation({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    agentId: v.id("agents"),
  },
  returns: v.null(),
  handler: async (ctx, { token, projectId, agentId }) => {
    operator(token);

    const project = await getProject(ctx, projectId);

    const agent = await ctx.db.get("agents", agentId);

    if (!agent || agent.projectId !== projectId)
      throw new ConvexError("Bot not found in this project.");

    if (!agent.profile.enabled) throw new ConvexError("This bot is disabled.");

    if (!project.running) throw new ConvexError("Project paused.");

    if (
      agent.status !== "error" &&
      agent.inbox !== "error" &&
      !agent.retryId &&
      !agent.chatRetry?.id
    )
      return null;

    if (agent.retryThreadId && agent.status === "error")
      await ctx.db.patch("threads", agent.retryThreadId, {
        state: "queued",
        report: false,
        summary: undefined,
        updated: Date.now(),
      });

    const reset = await cancelRecovery(ctx, agent);

    await ctx.db.patch("agents", agentId, {
      ...reset,
      status: agent.run ? "running" : "queued",
      error: undefined,
      chatError: undefined,
    });

    const { chatRetry, ...ready } = agent;

    if (agent.inbox === "error" || chatRetry?.id) await wakeChat(ctx, ready);

    return null;
  },
});
