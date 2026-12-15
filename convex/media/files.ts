import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { imageLimits, imageMimeTypes } from "../../shared/media.ts";
import type { imageRef, imageUpload } from "../../shared/media.ts";
import { turn } from "../../shared/swarm.ts";
import type { Id } from "../_generated/dataModel.js";
import { mutation } from "../_generated/server.js";
import type { MutationCtx, QueryCtx } from "../_generated/server.js";
import { text } from "../access.ts";
import { identify } from "../activity.ts";

type Image = Infer<typeof imageRef>;

export const uploadUrl = mutation({
  args: {
    token: v.optional(v.string()),
    projectId: v.optional(v.id("projects")),
    actor: v.optional(turn),
  },
  returns: v.string(),
  handler: async (ctx, { actor, token, projectId }) => {
    if (actor && token === undefined && projectId === undefined)
      await identify(ctx, actor);
    else if (!actor && token !== undefined && projectId)
      await identify(ctx, { token, projectId });
    else
      throw new ConvexError(
        "Provide either operator credentials or a bot turn.",
      );

    return ctx.storage.generateUploadUrl();
  },
});

function owner(ctx: QueryCtx, storageId: Id<"_storage">) {
  return ctx.db
    .query("imageOwners")
    .withIndex("by_storage", (q) => q.eq("storageId", storageId))
    .unique();
}

export async function validateUploads(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  uploads?: Infer<typeof imageUpload>[],
) {
  if (!uploads?.length) return undefined;

  if (uploads.length > imageLimits.maxCount)
    throw new ConvexError(`Attach up to ${imageLimits.maxCount} images.`);

  const unique = new Map(uploads.map((upload) => [upload.storageId, upload]));

  return Promise.all(
    Array.from(unique.values(), async ({ storageId, name }) => {
      const meta = await ctx.db.system.get("_storage", storageId);

      if (!meta) throw new ConvexError("Image not found. Upload it again.");

      const contentType = imageMimeTypes.find(
        (type) => type === meta.contentType,
      );

      if (!contentType || meta.size <= 0 || meta.size > imageLimits.maxBytes) {
        await ctx.storage.delete(storageId);

        throw new ConvexError("Choose a PNG, JPEG, WebP or GIF up to 5 MB.");
      }

      const existing = await owner(ctx, storageId);

      if (existing && existing.projectId !== projectId)
        throw new ConvexError("Image belongs to another project.");

      if (!existing)
        await ctx.db.insert("imageOwners", { projectId, storageId });

      return {
        storageId,
        name: name.trim().slice(0, 120) || "image",
        contentType,
      };
    }),
  );
}

export function attachmentBody(body: string, images?: Image[]) {
  return images?.length && !body.trim() ? "" : text(body);
}

export async function hydrateImages(ctx: QueryCtx, refs?: Image[]) {
  if (!refs?.length) return undefined;

  const resolved = await Promise.all(
    refs.map(async (item) => {
      const url = await ctx.storage.getUrl(item.storageId);

      return url ? { ...item, url } : null;
    }),
  );

  const images = resolved.filter((item) => item !== null);

  return images.length ? images : undefined;
}

export async function withImages<T extends { images?: Image[] | undefined }>(
  ctx: QueryCtx,
  row: T,
) {
  const { images, ...fields } = row;

  const resolved = images && (await hydrateImages(ctx, images));

  return { ...fields, ...(resolved ? { images: resolved } : {}) };
}

export async function deleteImages(ctx: MutationCtx, refs?: Image[]) {
  if (!refs?.length) return;

  const ids = new Set(refs.map((ref) => ref.storageId));

  await Promise.all(
    Array.from(ids, async (id) => {
      const record = await owner(ctx, id);

      if (record) await ctx.db.delete("imageOwners", record._id);

      if (await ctx.db.system.get("_storage", id)) await ctx.storage.delete(id);
    }),
  );
}
