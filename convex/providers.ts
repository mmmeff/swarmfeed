import { ConvexError, v } from "convex/values";
import { connection, provider } from "../shared/providers.ts";
import { mutation, query } from "./_generated/server.js";
import type { QueryCtx } from "./_generated/server.js";
import { host, operator } from "./env.ts";

const maxConnections = 24;

export async function connections(ctx: QueryCtx) {
  const rows = await ctx.db.query("connections").take(maxConnections);

  return rows.toSorted((a, b) => b.priority - a.priority);
}

async function lookup(ctx: QueryCtx, id: string) {
  return ctx.db
    .query("connections")
    .withIndex("by_connection", (q) => q.eq("id", id))
    .unique();
}

export const list = query({
  args: { token: v.string() },
  returns: v.array(v.object({ ...connection.fields, models: v.number() })),
  handler: async (ctx, { token }) => {
    operator(token);

    const summaries = [];

    for (const row of await connections(ctx)) {
      const {
        id,
        provider: kind,
        label,
        priority,
        updated,
        limitedUntil,
      } = row;

      summaries.push({
        id,
        provider: kind,
        label,
        priority,
        updated,
        models: row.models.length,
        ...(limitedUntil === undefined ? {} : { limitedUntil }),
      });
    }

    return summaries;
  },
});

export const register = mutation({
  args: {
    token: v.string(),
    id: v.string(),
    provider,
    label: v.string(),
    models: connection.fields.models,
  },
  returns: v.null(),
  handler: async (ctx, { token, id, provider: kind, label, models }) => {
    host(token);

    if (
      !models.length ||
      models.length > 2000 ||
      !label.trim() ||
      label.length > 64
    )
      throw new ConvexError("Invalid provider catalog.");

    const current = await lookup(ctx, id);

    const rows = await connections(ctx);

    if (
      rows.some(
        (row) =>
          row.id !== id && row.label.toLowerCase() === label.toLowerCase(),
      )
    )
      throw new ConvexError("Choose a unique connection name.");

    if (current) {
      if (current.provider !== kind)
        throw new ConvexError("Provider mismatch.");

      await ctx.db.patch("connections", current._id, {
        label,
        models,
        updated: Date.now(),
        limitedUntil: undefined,
      });
    } else {
      if (rows.length >= maxConnections)
        throw new ConvexError("Remove a connection before adding another.");

      await ctx.db.insert("connections", {
        id,
        provider: kind,
        label,
        models,
        priority: 0,
        updated: Date.now(),
      });
    }

    return null;
  },
});

export const select = mutation({
  args: { token: v.string(), id: v.string() },
  returns: v.null(),
  handler: async (ctx, { token, id }) => {
    operator(token);

    const row = await lookup(ctx, id);

    if (!row) throw new ConvexError("Connection no longer exists.");

    await ctx.db.patch("connections", row._id, { priority: Date.now() });

    return null;
  },
});

export const update = mutation({
  args: {
    token: v.string(),
    id: v.string(),
    change: v.union(
      v.object({ kind: v.literal("remove") }),
      v.object({ kind: v.literal("limited"), until: v.number() }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { token, id, change }) => {
    host(token);

    const row = await lookup(ctx, id);

    if (!row) return null;

    if (change.kind === "remove") await ctx.db.delete("connections", row._id);
    else
      await ctx.db.patch("connections", row._id, {
        limitedUntil: change.until,
      });

    return null;
  },
});
