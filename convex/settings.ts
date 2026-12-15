import { ConvexError, v } from "convex/values";
import {
  binding,
  inventory,
  resource,
  resourceName,
} from "../shared/settings.ts";
import type { Resource } from "../shared/settings.ts";
import { limits } from "../shared/swarm.ts";
import { mutation, query } from "./_generated/server.js";
import { text } from "./access.ts";
import { configuration, keyOf, resolveCatalog } from "./catalog.ts";
import { host, operator } from "./env.ts";

function endpoint(input: string) {
  const value = text(input, 500);

  const invalid = new ConvexError(
    "Use an HTTPS endpoint or local HTTP without credentials, a query or a fragment.",
  );

  if (!URL.canParse(value)) throw invalid;

  const url = new URL(value);

  const local =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  if (
    (!local && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw invalid;

  return value;
}

function clean(entry: Resource) {
  const name = text(entry.kind === "model" ? entry.provider : entry.name, 48);

  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/u.test(name))
    throw new ConvexError(
      "Start with a letter and use only letters, numbers, underscores and hyphens.",
    );

  if (entry.kind === "model") {
    return {
      ...entry,
      provider: name,
      model: text(entry.model, 120),
      baseURL: endpoint(entry.baseURL),
    };
  }

  if (entry.kind === "mcp") return { ...entry, name, url: endpoint(entry.url) };

  const description = entry.description?.trim();

  return {
    kind: entry.kind,
    name,
    ...(description ? { description: text(description, 240) } : {}),
    instructions: text(entry.instructions, 8000),
  };
}

export const configure = mutation({
  args: { token: v.string(), root: v.string(), source: inventory },
  returns: v.null(),
  handler: async (ctx, { token, root, source }) => {
    host(token);

    const current = await ctx.db.query("settings").unique();

    if (
      current &&
      current.catalog.root !== root &&
      (await ctx.db.query("projects").first())
    )
      throw new ConvexError(
        "This deployment already has projects under a different workspace root.",
      );

    const { catalog } = resolveCatalog(
      root,
      source,
      current?.changes ?? [],
      current?.preferred,
    );

    if (current)
      await ctx.db.patch("settings", current._id, { catalog, source });
    else await ctx.db.insert("settings", { catalog, source });

    return null;
  },
});

export const list = query({
  args: { token: v.string() },
  returns: v.object({ entries: v.array(resource), bindings: v.array(binding) }),
  handler: async (ctx, { token }) => {
    operator(token);

    const { entries, source } = await configuration(ctx);

    return { entries, bindings: source.bindings };
  },
});

export const change = mutation({
  args: {
    token: v.string(),
    change: v.union(
      v.object({
        action: v.literal("save"),
        entry: resource,
        original: v.union(resource, v.null()),
      }),
      v.object({ action: v.literal("remove"), entry: resource }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { token, change: edit }) => {
    operator(token);

    const {
      id,
      current,
      catalog,
      entries,
      source,
      changes,
      preferred: savedDefault,
    } = await configuration(ctx);

    const item = clean(edit.entry);
    const key = keyOf(item);
    const prior = entries.find((entry) => keyOf(entry) === key);
    const original = edit.action === "save" ? edit.original : item;

    if (original === null && prior)
      throw new ConvexError("That name is already in use.");

    if (
      original &&
      (!prior ||
        keyOf(original) !== key ||
        (original.kind === "model" &&
          prior.kind === "model" &&
          original.baseURL !== prior.baseURL) ||
        (original.kind === "skill" &&
          prior.kind === "skill" &&
          (original.description !== prior.description ||
            original.instructions !== prior.instructions)) ||
        (original.kind === "mcp" &&
          prior.kind === "mcp" &&
          original.url !== prior.url))
    )
      throw new ConvexError("This entry changed. Reopen it before saving.");

    if (edit.action === "remove") {
      if (
        item.kind === "model" &&
        current.harness &&
        [
          current.harness.orchestrator.model,
          current.harness.agent.model,
        ].includes(resourceName(item))
      )
        throw new ConvexError(
          "Change the Harness defaults before removing this model.",
        );

      const agents = await ctx.db
        .query("agents")
        .take(limits.agents * limits.projects);

      const user = agents.find(({ profile }) =>
        item.kind === "model"
          ? profile.model === resourceName(item)
          : item.kind === "skill"
            ? profile.skills?.includes(item.name)
            : profile.integrations.includes(item.name),
      );

      if (user)
        throw new ConvexError(
          `Remove this option from @${user.profile.name} before deleting it.`,
        );
    }

    const next = changes.filter((record) => record.key !== key);
    const base = source.entries.some((entry) => keyOf(entry) === key);

    if (edit.action === "save") next.push({ key, value: item });
    else if (base) next.push({ key, value: null });

    const preferred =
      edit.action === "remove" &&
      item.kind === "model" &&
      resourceName(item) === savedDefault
        ? undefined
        : savedDefault;

    const resolved = resolveCatalog(catalog.root, source, next, preferred);

    await ctx.db.patch("settings", id, {
      changes: next,
      catalog: resolved.catalog,
      preferred,
    });

    return null;
  },
});
