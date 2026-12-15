import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, isAbsolute, resolve, sep } from "node:path";
import type { ConvexClient } from "convex/browser";
import type { Infer } from "convex/values";
import { api } from "../convex/_generated/api.js";
import { imageLimits, imageMimeTypes } from "../shared/media.ts";
import type { imageView } from "../shared/media.ts";
import type { turn } from "../shared/swarm.ts";

export type Attachment = Infer<typeof imageView>;

function localOrigin(deployment: string | undefined) {
  if (!deployment) throw new Error("Missing local Convex deployment.");

  const origin = new URL(deployment);

  if (
    !/^https?:$/u.test(origin.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)
  )
    throw new Error("Images require a local Convex deployment.");

  return origin.origin;
}

const pngSignature = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(pngSignature)) return "image/png";

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";

  const header = bytes.toString("latin1", 0, 6);

  if (header === "GIF87a" || header === "GIF89a") return "image/gif";

  if (header.startsWith("RIFF") && bytes.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";

  throw new Error("Only PNG, JPEG, WebP or GIF images can be attached.");
}

function isUpload(value: unknown): value is Pick<Attachment, "storageId"> {
  return (
    typeof value === "object" &&
    value !== null &&
    "storageId" in value &&
    typeof value.storageId === "string" &&
    value.storageId.length > 0
  );
}

async function workspaceImage(root: string, path: string, signal: AbortSignal) {
  if (!path.trim() || isAbsolute(path))
    throw new Error("Use a relative image path inside the workspace.");

  const full = await realpath(resolve(root, path));

  if (!full.startsWith(root + sep))
    throw new Error("Images must be inside the workspace.");

  const file = await open(
    full,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );

  try {
    const info = await file.stat();

    if (!info.isFile() || !info.size || info.size > imageLimits.maxBytes)
      throw new Error("Choose a nonempty image up to 5 MB.");

    const bytes = await file.readFile({ signal });

    if (!bytes.byteLength || bytes.byteLength > imageLimits.maxBytes)
      throw new Error("Choose a nonempty image up to 5 MB.");

    return { bytes, name: basename(full), contentType: imageType(bytes) };
  } finally {
    await file.close();
  }
}

export async function uploadWorkspaceImages(
  client: ConvexClient,
  actor: Infer<typeof turn>,
  directory: string,
  paths: readonly string[],
  baseUrl: string,
  signal: AbortSignal,
) {
  if (paths.length > imageLimits.maxCount)
    throw new Error(`Attach up to ${imageLimits.maxCount} images.`);

  const origin = localOrigin(baseUrl);

  const root = await realpath(directory);

  const images = await Promise.all(
    paths.map((path) => workspaceImage(root, path, signal)),
  );

  return Promise.all(
    images.map(async ({ bytes, name, contentType }) => {
      const url = new URL(
        await client.mutation(api.media.files.uploadUrl, { actor }),
      );

      if (url.origin !== origin || url.username || url.password)
        throw new Error("Invalid Convex image upload URL.");

      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: bytes,
        redirect: "error",
        signal,
      });

      if (!response.ok) {
        await response.body?.cancel();

        throw new Error(`Could not upload image: ${name}`);
      }

      const result: unknown = await response.json();

      if (!isUpload(result)) throw new Error("Invalid Convex upload response.");

      return { storageId: result.storageId, name };
    }),
  );
}

export async function loadImages(
  attachments: Attachment[],
  deployment: string | undefined,
  signal: AbortSignal,
) {
  if (!attachments.length) return [];

  const origin = localOrigin(deployment);

  const images = attachments.slice(0, imageLimits.maxCount);

  return Promise.all(
    images.map(async ({ url, name, contentType }) => {
      const source = new URL(url);
      const mediaType = imageMimeTypes.find((type) => type === contentType);

      if (
        source.origin !== origin ||
        source.username ||
        source.password ||
        !source.pathname.startsWith("/api/storage/") ||
        !mediaType
      )
        throw new Error("Invalid Convex image attachment.");

      const response = await fetch(source, {
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });

      if (
        !response.ok ||
        !response.body ||
        response.headers.get("content-type")?.split(";")[0] !== mediaType ||
        Number(response.headers.get("content-length")) > imageLimits.maxBytes
      ) {
        await response.body?.cancel();

        throw new Error(`Could not load image: ${name}`);
      }

      const chunks: Uint8Array[] = [];
      let size = 0;

      for await (const chunk of response.body) {
        if (!(chunk instanceof Uint8Array))
          throw new Error("Invalid image data.");

        size += chunk.byteLength;

        if (size > imageLimits.maxBytes)
          throw new Error(`Image too large: ${name}`);

        chunks.push(chunk);
      }

      if (!size) throw new Error(`Empty image: ${name}`);

      const data = Buffer.concat(chunks, size);

      return {
        data,
        name,
        mediaType,
        get base64() {
          return data.toString("base64");
        },
      };
    }),
  );
}

export type LoadedImage = Awaited<ReturnType<typeof loadImages>>[number];
