import { useMutation } from "convex/react";
import { ArrowUp } from "lucide-react";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { limits } from "../../shared/swarm.ts";
import { Button } from "@/components/ui/button.tsx";
import { formKeys, focusField } from "@/lib/form-keys.ts";
import { Avatar } from "./avatar.tsx";
import {
  AttachImageButton,
  AttachmentStrip,
} from "./media/attachment-strip.tsx";
import { maxImageCount, useImageDrafts } from "./media/use-image-drafts.ts";
import { useMentionComposer } from "./mentions/mention-menu.tsx";
import type { Bot, Post, Scope } from "./types.ts";
import { useCommand } from "./use-command.ts";

export type ComposerProps = { scope: Scope; bots?: readonly Bot[] } & (
  { mode: "feed" } | { mode: "reply"; postId: Post["_id"]; close: () => void }
);

export function Composer(props: ComposerProps) {
  const { mode, scope } = props;
  const post = useMutation(api.feed.submit);
  const reply = useMutation(api.feed.respond);
  const getUploadUrl = useMutation(api.media.files.uploadUrl);
  const [body, setBody] = useState("");
  const { run, pending, error } = useCommand();
  const media = useImageDrafts(() => getUploadUrl(scope));

  const mentions = useMentionComposer({
    bots: props.bots ?? [],
    body,
    setBody,
  });

  const label = mode === "reply" ? "Reply to this post" : "Post to the swarm…";
  const message = media.error ?? error;

  const submitDisabled =
    pending || media.uploading || (!body.trim() && !media.ready.length);

  const cancelReply =
    props.mode === "reply"
      ? () => {
          media.clear();

          props.close();
        }
      : undefined;

  return (
    <form
      className="composer composer-drop-zone"
      {...media.dropHandlers}
      data-dragging={media.dragging}
      ref={mode === "reply" ? focusField : undefined}
      onSubmit={(event) => {
        event.preventDefault();

        if (submitDisabled) return;

        const input = {
          body,
          requestId: crypto.randomUUID(),
          ...(media.ready.length ? { images: media.ready } : {}),
        };

        run(async () => {
          if (props.mode === "reply") {
            await reply({
              actor: scope,
              postId: props.postId,
              action: "reply",
              ...input,
            });
          } else await post({ actor: scope, ...input });

          setBody("");

          media.clear();

          if (props.mode === "reply") props.close();
        });
      }}
    >
      <Avatar name="Operator" size={mode === "feed" ? 38 : 30} />
      <div>
        <div className="mention-anchor">
          <textarea
            {...mentions.textareaProps}
            onPaste={media.onPaste}
            onKeyDown={(event) => {
              if (mentions.onKeyDown(event)) return;

              formKeys(event, pending ? undefined : cancelReply);
            }}
            aria-label={label}
            placeholder={label}
            rows={mode === "reply" ? 1 : 2}
            maxLength={limits.body}
            required={media.ready.length === 0}
            disabled={pending}
          />
          {mentions.menu}
        </div>
        <AttachmentStrip
          drafts={media.drafts}
          onRemove={media.remove}
          disabled={pending}
        />
        {message && <p role="alert">{message}</p>}
        <div className="actions">
          <AttachImageButton
            onFiles={media.addFiles}
            disabled={pending}
            remaining={maxImageCount - media.drafts.length}
          />
          {cancelReply && (
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={cancelReply}
            >
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={submitDisabled}>
            {mode === "reply" ? "Reply" : "Post"}
            <ArrowUp />
          </Button>
        </div>
      </div>
    </form>
  );
}
