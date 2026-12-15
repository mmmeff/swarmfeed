import { useMutation } from "convex/react";
import type { Infer } from "convex/values";
import { ArrowUp } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api.js";
import type { imageUpload } from "../../../shared/media.ts";
import { limits } from "../../../shared/swarm.ts";
import { Button } from "@/components/ui/button.tsx";
import { formKeys } from "@/lib/form-keys.ts";
import {
  AttachImageButton,
  AttachmentStrip,
} from "../media/attachment-strip.tsx";
import { maxImageCount, useImageDrafts } from "../media/use-image-drafts.ts";
import type { Bot, Scope } from "../types.ts";

interface Outgoing {
  body: string;
  images?: Infer<typeof imageUpload>[];
  requestId: string;
}

export interface PrivateComposerProps {
  scope: Scope;
  agentId: Bot["_id"];
  lead?: boolean;
  name: string;
  disabled: boolean;
  onSend: () => void;
}

export function PrivateComposer({
  scope,
  agentId,
  lead,
  name,
  disabled,
  onSend,
}: PrivateComposerProps) {
  const send = useMutation(api.chat.send);
  const getUploadUrl = useMutation(api.media.files.uploadUrl);
  const media = useImageDrafts(() => getUploadUrl(scope));
  const [body, setBody] = useState("");
  const [failed, setFailed] = useState<Outgoing[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const clearDrafts = useRef(media.clear);
  const clearOnUnmount = useCallback(() => clearDrafts.current, []);
  const label = lead ? `Message @${name} privately` : `Steer @${name}…`;

  const cannotSend =
    disabled ||
    media.uploading ||
    (media.ready.length === 0 && body.trim().length === 0);

  function submit(message: Outgoing) {
    void send({ ...scope, agentId, ...message }).catch((cause: unknown) => {
      performance.mark("swarmfeed.message.failed", {
        detail: cause instanceof Error ? cause.name : "Unknown",
      });

      setFailed((current) => [...current, message]);
    });

    onSend();
  }

  return (
    <>
      {failed.map((message) => (
        <div role="alert" key={message.requestId}>
          Couldn’t send “
          {message.body.trim().slice(0, 80) || message.images?.[0]?.name}”{" "}
          <Button
            variant="link"
            disabled={disabled}
            onClick={() => {
              setFailed((current) =>
                current.filter((item) => item.requestId !== message.requestId),
              );

              submit(message);
            }}
          >
            Retry
          </Button>
        </div>
      ))}
      <form
        ref={clearOnUnmount}
        className="composer private-compose composer-drop-zone"
        {...(disabled ? {} : media.dropHandlers)}
        data-dragging={media.dragging}
        onSubmit={(event) => {
          event.preventDefault();

          if (cannotSend) return;

          submit({
            body,
            requestId: crypto.randomUUID(),
            ...(media.ready.length ? { images: media.ready } : {}),
          });

          setBody("");

          media.clear();

          input.current?.focus();
        }}
      >
        <AttachmentStrip
          drafts={media.drafts}
          onRemove={media.remove}
          disabled={disabled}
        />
        {media.error && <p role="alert">{media.error}</p>}
        <textarea
          onKeyDown={(event) => formKeys(event)}
          onPaste={media.onPaste}
          aria-label={label}
          placeholder={label}
          rows={2}
          ref={input}
          disabled={disabled}
          value={body}
          required={media.ready.length === 0}
          enterKeyHint="send"
          maxLength={limits.body}
          onChange={(event) => setBody(event.target.value)}
        />
        <div className="actions">
          <AttachImageButton
            onFiles={media.addFiles}
            disabled={disabled}
            remaining={maxImageCount - media.drafts.length}
          />
          <Button type="submit" disabled={cannotSend}>
            Send
            <ArrowUp />
          </Button>
        </div>
      </form>
    </>
  );
}
