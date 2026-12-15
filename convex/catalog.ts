import { ConvexError } from "convex/values";
import type { Infer } from "convex/values";
import { credentialFor, resourceName } from "../shared/settings.ts";
import type { Resource, inventory } from "../shared/settings.ts";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";

export function keyOf(entry: Resource) {
  return `${entry.kind}:${resourceName(entry)}`;
}

function mergedEntries(
  source: Infer<typeof inventory>,
  changes: NonNullable<Doc<"settings">["changes"]>,
) {
  const records = new Map(source.entries.map((entry) => [keyOf(entry), entry]));

  for (const { key, value } of changes) {
    if (value) records.set(key, value);
    else records.delete(key);
  }

  return Array.from(records.values());
}

export function resolveCatalog(
  root: string,
  source: Infer<typeof inventory>,
  changes: NonNullable<Doc<"settings">["changes"]>,
  preferred?: string,
) {
  const entries = mergedEntries(source, changes);
  const models = [];
  const integrations = [];
  const skills = [];

  for (const entry of entries) {
    switch (entry.kind) {
      case "model":
        models.push({
          id: resourceName(entry),
          provider: entry.provider,
          ready: credentialFor(entry, source.bindings)?.ready ?? true,
        });

        break;
      case "skill":
        skills.push(entry.name);

        break;
      case "mcp":
        integrations.push(entry.name);

        break;
    }
  }

  if (models.length > 32 || skills.length > 64 || integrations.length > 16)
    throw new ConvexError(
      "A host supports 32 models, 64 skills and 16 MCP servers.",
    );

  const preferredModel =
    models.find((model) => model.ready && model.id === preferred) ??
    models.find((model) => model.ready);

  return {
    entries,
    catalog: {
      root,
      models,
      skills,
      integrations,
      ...(preferredModel ? { defaultModel: preferredModel.id } : {}),
    },
  };
}

export async function configuration(ctx: QueryCtx) {
  const current = await ctx.db.query("settings").unique();

  if (!current?.source)
    throw new ConvexError(
      "Restart the Swarmfeed host to load global settings.",
    );

  const { source, catalog, changes = [] } = current;

  return {
    id: current._id,
    current,
    source,
    changes,
    entries: mergedEntries(source, changes),
    catalog,
    preferred: current.preferred,
  };
}
