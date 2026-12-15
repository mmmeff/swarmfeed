import {
  Check,
  ChevronRight,
  CircleAlert,
  CircleStop,
  FileText,
  LoaderCircle,
} from "lucide-react";
import { memo } from "react";
import { ChunkText } from "@/components/ui/chunk-text.tsx";
import { Avatar } from "../avatar.tsx";
import { Markdown } from "../markdown.tsx";
import { ImageGallery } from "../media/image-gallery.tsx";
import type { StreamItem } from "../types.ts";
import { ToolRecord } from "./tool-record.tsx";

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

const stateIcons = {
  running: LoaderCircle,
  done: Check,
  failed: CircleAlert,
  cancelled: CircleStop,
};

function reveal(node: HTMLDivElement | null) {
  node?.scrollIntoView({ block: "center" });
}

export interface StreamEntryProps {
  item: StreamItem;
  name: string;
  lead: boolean;
  focused: boolean;
  fresh: boolean;
}

export const StreamEntry = memo(
  function StreamEntry({ item, name, lead, focused, fresh }: StreamEntryProps) {
    const { kind, body, state, at } = item;
    const date = new Date(at);

    const stamp = (
      <time dateTime={date.toISOString()} title={date.toLocaleString()}>
        {clock.format(date)}
      </time>
    );

    const live = state === "running";
    const Icon = stateIcons[state];
    const operator = kind === "operator";

    return (
      <div
        className="stream-entry"
        data-kind={kind}
        data-state={state}
        data-focus={focused}
        ref={focused ? reveal : undefined}
      >
        {kind === "start" ? (
          <div className="turn-boundary">
            <span>
              <ChunkText text={body} fresh={fresh} />
            </span>
            <span className="turn-model mono">{item.name}</span>
            {stamp}
          </div>
        ) : kind === "tool" ? (
          <ToolRecord item={item} icon={Icon} focused={focused} fresh={fresh} />
        ) : kind === "operator" || kind === "sent" || kind === "assistant" ? (
          <div className="stream-message">
            <Avatar
              name={operator ? "Operator" : name}
              size={28}
              lead={!operator && lead}
            />
            <div>
              <header>
                <strong>
                  {operator
                    ? "You"
                    : kind === "sent"
                      ? `@${name}`
                      : "Work note"}
                </strong>
                {stamp}
                {item.pending && <small>Queued</small>}
                {state === "cancelled" && <small>Interrupted</small>}
              </header>
              {body.trim() && (
                <Markdown body={body} live={live} fresh={fresh && !operator} />
              )}
              {item.images?.length ? (
                <ImageGallery images={item.images} />
              ) : null}
            </div>
          </div>
        ) : kind === "reasoning" ? (
          <details className="stream-context" open={focused || live}>
            <summary>
              <FileText size={14} />
              {live ? "Thinking" : "Reasoning"}
              <ChevronRight className="expand" size={14} />
            </summary>
            <Markdown body={body} live={live} fresh={fresh} />
          </details>
        ) : kind === "context" ? (
          <details className="stream-context" open={focused}>
            <summary>
              <FileText size={14} />
              Context
              <span>
                <ChunkText text={body.slice(0, 120)} fresh={fresh} />
              </span>
              <ChevronRight className="expand" size={14} />
            </summary>
            <pre>
              <ChunkText text={body} fresh={fresh} />
            </pre>
          </details>
        ) : (
          <div className="stream-note">
            {kind === "status" ? <span className="dot" /> : <Icon size={15} />}
            <span>
              <ChunkText text={body} fresh={fresh && kind === "status"} />
            </span>
            {stamp}
          </div>
        )}
      </div>
    );
  },
  (previous, next) =>
    previous.item.number === next.item.number &&
    previous.item.revision === next.item.revision &&
    previous.item.state === next.item.state &&
    previous.item.pending === next.item.pending &&
    previous.item.images === next.item.images &&
    previous.focused === next.focused &&
    previous.fresh === next.fresh &&
    previous.lead === next.lead &&
    previous.name === next.name,
);
