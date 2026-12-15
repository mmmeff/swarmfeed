import { CircleAlert, ImagePlus, LoaderCircle, X } from "lucide-react";
import Image from "next/image";
import { useRef } from "react";
import { Button } from "@/components/ui/button.tsx";
import { imageAccept } from "./use-image-drafts.ts";
import type { ImageDraft } from "./use-image-drafts.ts";

export function AttachmentStrip({
  drafts,
  onRemove,
  disabled,
}: {
  drafts: readonly ImageDraft[];
  onRemove: (id: string) => void;
  disabled?: boolean;
}) {
  if (drafts.length === 0) return null;

  return (
    <ul className="attachment-strip" aria-label="Attached images">
      {drafts.map((draft) => (
        <li
          key={draft.id}
          className="attachment-chip"
          data-status={draft.status}
          title={draft.error ?? draft.name}
        >
          <Image
            src={draft.previewUrl}
            width={64}
            height={64}
            unoptimized
            alt={draft.name}
          />
          {draft.status === "uploading" && (
            <output className="attachment-overlay">
              <LoaderCircle size={20} />
              <span className="sr-only">Uploading {draft.name}</span>
            </output>
          )}
          {draft.status === "error" && (
            <span className="attachment-overlay" role="alert">
              <CircleAlert size={20} />
              <span className="sr-only">{draft.error}</span>
            </span>
          )}
          <button
            type="button"
            aria-label={`Remove ${draft.name}`}
            disabled={disabled}
            onClick={() => onRemove(draft.id)}
          >
            <X size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function AttachImageButton({
  onFiles,
  disabled,
  remaining,
}: {
  onFiles: (files: FileList) => void;
  disabled?: boolean;
  remaining: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const unavailable = disabled || remaining <= 0;

  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        accept={imageAccept}
        multiple
        disabled={unavailable}
        aria-label="Choose images"
        onChange={({ currentTarget }) => {
          if (currentTarget.files) onFiles(currentTarget.files);

          currentTarget.value = "";
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Attach images"
        title="Attach images"
        disabled={unavailable}
        onClick={() => input.current?.click()}
      >
        <ImagePlus />
      </Button>
    </>
  );
}
