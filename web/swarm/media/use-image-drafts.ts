import type { Infer } from "convex/values";
import { useRef, useState } from "react";
import type { ClipboardEvent, DragEvent } from "react";
import { imageLimits, imageMimeTypes } from "../../../shared/media.ts";
import type { imageUpload } from "../../../shared/media.ts";

export const acceptedImageTypes = imageMimeTypes;

export const imageAccept = acceptedImageTypes.join(",");

export const maxImageBytes = imageLimits.maxBytes;

export const maxImageCount = imageLimits.maxCount;

type Upload = Infer<typeof imageUpload>;

export type ImageDraft = {
  id: string;
  name: string;
  contentType: string;
  previewUrl: string;
  status: "uploading" | "ready" | "error";
  storageId?: Upload["storageId"];
  error?: string;
};

function isUploadResult(value: unknown): value is Pick<Upload, "storageId"> {
  return (
    typeof value === "object" &&
    value !== null &&
    "storageId" in value &&
    typeof value.storageId === "string" &&
    value.storageId.length > 0
  );
}

function fileError(file: File) {
  if (acceptedImageTypes.every((type) => type !== file.type))
    return "Choose a PNG, JPEG, WebP or GIF image.";

  if (file.size === 0) return `${file.name} is empty.`;

  if (file.size > maxImageBytes)
    return `${file.name} exceeds the ${maxImageBytes / (1024 * 1024)} MB limit.`;

  return undefined;
}

type LiveDraft = { previewUrl: string; controller: AbortController };

function release(draft: LiveDraft) {
  draft.controller.abort();

  URL.revokeObjectURL(draft.previewUrl);
}

export function useImageDrafts(getUploadUrl: () => Promise<string>) {
  const [drafts, setDrafts] = useState<ImageDraft[]>([]);
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const live = useRef(new Map<string, LiveDraft>());

  async function upload(file: File, id: string, signal: AbortSignal) {
    let result: Pick<ImageDraft, "status" | "storageId" | "error">;

    try {
      const url = await getUploadUrl();

      if (signal.aborted) return;

      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
        signal,
      });

      const data: unknown = response.ok ? await response.json() : undefined;

      if (isUploadResult(data)) {
        result = { status: "ready", storageId: data.storageId };
      } else {
        throw new Error(`Invalid upload response (${response.status})`);
      }
    } catch (cause) {
      performance.mark(
        signal.aborted
          ? "swarmfeed.media.upload_cancelled"
          : "swarmfeed.media.upload_failed",
        { detail: cause instanceof Error ? cause.name : "Unknown" },
      );

      if (signal.aborted) return;

      result = {
        status: "error",
        error: `Couldn’t upload ${file.name}. Remove it and try again.`,
      };
    }

    if (live.current.has(id))
      setDrafts((current) =>
        current.map((draft) =>
          draft.id === id ? { ...draft, ...result } : draft,
        ),
      );
  }

  function addFiles(files: Iterable<File>) {
    let rejection: string | undefined;

    for (const file of files) {
      if (live.current.size >= maxImageCount) {
        rejection = `Attach up to ${maxImageCount} images.`;

        break;
      }

      const invalid = fileError(file);

      if (invalid) {
        rejection ??= invalid;

        continue;
      }

      const id = crypto.randomUUID();
      const previewUrl = URL.createObjectURL(file);
      const controller = new AbortController();

      live.current.set(id, { previewUrl, controller });

      setDrafts((current) => [
        ...current,
        {
          id,
          name: file.name,
          contentType: file.type,
          previewUrl,
          status: "uploading",
        },
      ]);

      void upload(file, id, controller.signal);
    }

    setError(rejection);
  }

  function remove(id: string) {
    const draft = live.current.get(id);

    if (draft === undefined) return;

    live.current.delete(id);

    release(draft);

    setDrafts((current) => current.filter((item) => item.id !== id));

    setError(undefined);
  }

  function clear() {
    for (const draft of live.current.values()) release(draft);

    live.current.clear();

    setDrafts([]);

    setError(undefined);
  }

  function onPaste(event: ClipboardEvent<HTMLElement>) {
    const { files, items } = event.clipboardData;

    const images = Array.from(files).filter((file) =>
      file.type.startsWith("image/"),
    );

    if (images.length === 0) {
      for (const item of items) {
        const file = item.getAsFile();

        if (file?.type.startsWith("image/")) images.push(file);
      }
    }

    if (images.length === 0) return;

    event.preventDefault();

    addFiles(images);
  }

  const dropHandlers = {
    onDragEnter(event: DragEvent<HTMLElement>) {
      if (event.dataTransfer.types.includes("Files")) {
        depth.current += 1;

        if (depth.current === 1) setDragging(true);
      }
    },
    onDragOver(event: DragEvent<HTMLElement>) {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDragLeave() {
      if (depth.current === 0) return;

      depth.current -= 1;

      if (depth.current === 0) setDragging(false);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      if (event.dataTransfer.types.includes("Files")) {
        event.preventDefault();

        depth.current = 0;

        setDragging(false);

        addFiles(event.dataTransfer.files);
      }
    },
  };

  const ready: Upload[] = [];

  for (const { status, name, storageId } of drafts) {
    if (status === "ready" && storageId) ready.push({ storageId, name });
  }

  return {
    drafts,
    uploading: drafts.some((draft) => draft.status === "uploading"),
    ready,
    error,
    dragging,
    addFiles,
    remove,
    clear,
    onPaste,
    dropHandlers,
  };
}
