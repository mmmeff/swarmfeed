import { ConvexError, v } from "convex/values";
import { effectiveCatalog } from "../shared/harness.ts";
import { limits, profile } from "../shared/swarm.ts";
import { mutation, query } from "./_generated/server.js";
import type { Doc } from "./_generated/dataModel.js";
import { getProject, options, roster, text, visibleBot } from "./access.ts";
import { unlock } from "./activity.ts";
import { operator } from "./env.ts";
import { endTurn } from "./conversation/journal.ts";
import { resetConversation } from "./conversation/inbox.ts";
import { cancelRecovery } from "./conversation/recovery.ts";
import { checkSelection, configured } from "./harness.ts";
import { saveBot } from "./members.ts";
import { publicBot, publicProject } from "./records.ts";
import { schedulePatrol, stopPatrol } from "./orchestrator.ts";

export function visibleProject({
  patrolId: _patrolId,
  ...project
}: Doc<"projects">) {
  return project;
}

export const list = query({
  args: { token: v.string() },
  returns: v.object({
    projects: v.array(publicProject),
    catalog: effectiveCatalog,
  }),
  handler: async (ctx, { token }) => {
    operator(token);

    return {
      projects: (
        await ctx.db.query("projects").order("desc").take(limits.projects)
      ).map(visibleProject),
      catalog: await options(ctx),
    };
  },
});

export const create = mutation({
  args: {
    token: v.string(),
    name: v.string(),
    directory: v.string(),
    goal: v.string(),
    orchestrator: profile,
  },
  returns: v.id("projects"),
  handler: async (ctx, args) => {
    operator(args.token);

    const directory = text(args.directory, 96);

    if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(directory))
      throw new ConvexError(
        "Use a single folder name under the workspace root.",
      );

    const projects = await ctx.db.query("projects").take(limits.projects);

    if (
      projects.some(
        (project) =>
          project.directory.toLowerCase() === directory.toLowerCase(),
      )
    )
      throw new ConvexError("Another project already uses this directory.");

    if (projects.length >= limits.projects)
      throw new ConvexError("This host has reached its project limit.");

    const id = await ctx.db.insert("projects", {
      directory,
      name: text(args.name, 80),
      goal: text(args.goal),
      running: false,
      launched: false,
    });

    await saveBot(ctx, await getProject(ctx, id), args.orchestrator, "create");

    return id;
  },
});

export const members = query({
  args: { token: v.string(), projectId: v.id("projects") },
  returns: v.array(publicBot),
  handler: async (ctx, args) => {
    operator(args.token);

    return (await roster(ctx, args.projectId)).map(visibleBot);
  },
});

export const save = mutation({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    agentId: v.optional(v.id("agents")),
    profile,
  },
  returns: v.id("agents"),
  handler: async (ctx, args) => {
    operator(args.token);

    return saveBot(
      ctx,
      await getProject(ctx, args.projectId),
      args.profile,
      "operator",
      args.agentId,
    );
  },
});

export const setRunning = mutation({
  args: {
    token: v.string(),
    projectId: v.id("projects"),
    running: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, { token, projectId, running }) => {
    operator(token);

    const project = await getProject(ctx, projectId);

    if (!running) await stopPatrol(ctx, project);
    else if (project.launched && (!project.running || !project.patrolId))
      await schedulePatrol(ctx, project);

    if (project.running === running) return null;

    await ctx.db.patch("projects", projectId, { running });

    const agents = await roster(ctx, projectId);

    if (running) {
      const catalog = await options(ctx);

      const defaults = configured(catalog);

      for (const bot of agents)
        if (bot.profile.enabled)
          checkSelection(
            bot.lead ? defaults.orchestrator : defaults.agent,
            bot.profile,
            catalog.models,
          );
    }

    await Promise.all(
      agents.map(async (agent) => {
        if (!running) {
          await endTurn(ctx, agent, "cancelled", "Project paused");

          await unlock(ctx, agent, { ...project, running });
        }

        await resetConversation(
          ctx,
          agent,
          running && agent.profile.enabled,
          "Project paused",
        );

        const queue =
          running && agent.profile.enabled && (project.launched || agent.lead);

        await ctx.db.patch("agents", agent._id, {
          ...(await cancelRecovery(ctx, agent)),
          status: queue ? "queued" : "idle",
          again: false,
          run: undefined,
          error: undefined,
        });
      }),
    );

    return null;
  },
});
