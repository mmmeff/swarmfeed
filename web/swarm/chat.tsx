import { useQuery } from "convex/react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsUpDown,
  History,
} from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";
import { useRef, useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { windowSize } from "../../shared/transcript.ts";
import { Button } from "@/components/ui/button.tsx";
import { ChunkText } from "@/components/ui/chunk-text.tsx";
import { useLiveEdge } from "@/lib/use-live-edge.ts";
import { Avatar } from "./avatar.tsx";
import { ChatFooter } from "./chat/chat-footer.tsx";
import { StreamEntry } from "./chat/stream-entry.tsx";
import { StreamHistory } from "./chat/stream-history.tsx";
import type { Bot, Scope, StreamItem } from "./types.ts";

export interface ChatProps {
  scope: Scope;
  bot: Bot;
  bots: Bot[];
  running: boolean;
  configured: boolean;
  onSelect: (id: Bot["_id"]) => void;
}

type Bookmark = { through: number } & (
  | { focus: number; snapshot?: undefined }
  | { focus?: undefined; snapshot: StreamItem[] }
);

export function Chat({
  scope,
  bot,
  bots,
  running,
  configured,
  onSelect,
}: ChatProps) {
  const address = { ...scope, agentId: bot._id };
  const [position, setPosition] = useState<Bookmark>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const head = useQuery(api.transcript.head, address);

  const page = useQuery(
    api.transcript.read,
    position?.snapshot
      ? "skip"
      : { ...address, ...(position ? { through: position.through } : {}) },
  );

  const items = page ?? position?.snapshot;
  const first = items?.at(0)?.number;
  const last = items?.at(-1)?.number;
  const latest = head?.latest ?? 0;
  const name = bot.profile.name;

  const edge = useLiveEdge(
    items && !position && !historyOpen ? (last ?? 0) : undefined,
  );

  const status =
    !running && bot.profile.enabled ? "Project paused" : head?.status;

  const working = bot.status === "running" || bot.inbox === "running";

  function seek(focus?: number) {
    setHistoryOpen(false);

    setPosition(
      focus === undefined
        ? undefined
        : {
            focus,
            through: Math.min(latest, focus + Math.floor((windowSize * 2) / 3)),
          },
    );

    if (focus === undefined && viewport.current) viewport.current.scrollTop = 0;
  }

  return (
    <section
      className="chat"
      data-history={historyOpen}
      aria-label={`${name} stream`}
    >
      <div className="chat-main" hidden={historyOpen}>
        <header className="chat-heading">
          <Menu.Root>
            <h1 className="chat-identity">
              <Menu.Trigger
                className="agent-trigger"
                aria-label="Agent stream"
                aria-description={name}
              >
                <Avatar name={name} size={30} lead={bot.lead} />
                <span className="select-label">{name}</span>
                <ChevronsUpDown size={16} aria-hidden="true" />
              </Menu.Trigger>
            </h1>
            <Menu.Portal>
              <Menu.Content
                className="switcher-menu agent-menu"
                aria-label="Agents"
                align="start"
                sideOffset={5}
                collisionPadding={12}
              >
                <Menu.RadioGroup value={bot._id}>
                  {bots.map((item) => (
                    <Menu.RadioItem
                      className="switcher-option agent-option"
                      key={item._id}
                      value={item._id}
                      textValue={item.profile.name}
                      onSelect={() => onSelect(item._id)}
                    >
                      <Avatar
                        name={item.profile.name}
                        size={20}
                        lead={item.lead}
                      />
                      <span className="select-label">{item.profile.name}</span>
                      <small>
                        {item.lead ? "Orchestrator" : item.activity}
                      </small>
                      <Menu.ItemIndicator>
                        <Check
                          className="select-check"
                          size={16}
                          aria-hidden="true"
                        />
                      </Menu.ItemIndicator>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
          <output
            aria-label="Agent status"
            className="chat-status"
            data-state={working ? "running" : bot.status}
            title={status}
          >
            <span className={working ? "dot live" : "dot"} />
            <span>
              <ChunkText text={status ?? "Connecting…"} />
            </span>
          </output>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Search and history"
            title="Search and history"
            onClick={() => setHistoryOpen(true)}
          >
            <History />
          </Button>
        </header>
        <div
          className="chat-scroll"
          ref={viewport}
          role="log"
          aria-label="Agent activity"
          aria-live="off"
          onScroll={(event) => {
            const gap = -event.currentTarget.scrollTop;

            if (!position && gap > 32 && items && last)
              setPosition({ through: last, snapshot: items });
            else if (position?.snapshot && gap < 2 && last === latest)
              setPosition(undefined);
          }}
        >
          <div className="chat-content">
            {!items ? (
              <output className="empty">Loading activity…</output>
            ) : !items.length ? (
              <p className="empty">@{name} hasn’t run yet.</p>
            ) : (
              <>
                {first && first > 1 && (
                  <Button
                    variant="link"
                    onClick={() =>
                      seek(Math.max(1, first - Math.floor(windowSize / 2)))
                    }
                  >
                    <ArrowUp />
                    Earlier messages
                  </Button>
                )}
                {items.map((item) => (
                  <StreamEntry
                    key={item.number}
                    item={item}
                    name={name}
                    lead={bot.lead}
                    fresh={item.number > edge}
                    focused={item.number === position?.focus}
                  />
                ))}
                {last && last < latest && (
                  <Button
                    variant="link"
                    onClick={() =>
                      seek(Math.min(latest, last + Math.floor(windowSize / 3)))
                    }
                  >
                    <ArrowDown />
                    Later messages
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
        {position !== undefined && (
          <div className="return-live">
            <Button onClick={() => seek()}>
              <ArrowDown />
              Jump to latest
              {latest > position.through &&
                ` · ${latest - position.through} new`}
            </Button>
          </div>
        )}
        <ChatFooter
          key={bot._id}
          scope={scope}
          bot={bot}
          running={running}
          configured={configured}
          onSend={() => seek()}
        />
      </div>
      {historyOpen && (
        <StreamHistory
          address={address}
          latest={latest}
          position={position?.focus ?? position?.through}
          onSeek={seek}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </section>
  );
}
