import { v } from "convex/values";

export const imageMimeTypes = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export const imageLimits = { maxBytes: 5 * 1024 * 1024, maxCount: 4 } as const;

export const imageUpload = v.object({
  storageId: v.id("_storage"),
  name: v.string(),
});

export const imageRef = v.object({
  ...imageUpload.fields,
  contentType: v.string(),
});

export const imageView = v.object({
  ...imageRef.fields,
  url: v.string(),
});
