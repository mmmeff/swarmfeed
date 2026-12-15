import { useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import {
  ArrowLeft,
  ArrowRight,
  ChevronFirst,
  ChevronLast,
  CircleAlert,
  History,
  MessageSquare,
  Search,
  Terminal,
  X,
} from "lucide-react";
import { useState } from "react";
import { api } from "../../../convex/_generated/api.js";
import { Button } from "@/components/ui/button.tsx";
import type { Bot, Scope } from "../types.ts";

type Filter = FunctionArgs<typeof api.transcript.find>["kind"];

const filters = [
  { kind: "start", label: "Turns", icon: History },
  { kind: "tool", label: "Tools", icon: Terminal },
  { kind: "error", label: "Errors", icon: CircleAlert },
  { kind: "operator", label: "You", icon: MessageSquare },
] as const;

const stamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export interface StreamHistoryProps {
  address: Scope & { agentId: Bot["_id"] };
  latest: number;
  position: number | undefined;
  onSeek: (number?: number) => void;
  onClose: () => void;
}

export function StreamHistory({
  address,
  latest,
  position,
  onSeek,
  onClose,
}: StreamHistoryProps) {
  const [term, setTerm] = useState("");
  const [kind, setKind] = useState<Filter>();
  const [cursors, setCursors] = useState<string[]>([]);
  const [scrub, setScrub] = useState<number>();
  const selected = kind ?? (term.trim() ? undefined : "start");

  const page = useQuery(api.transcript.find, {
    ...address,
    term,
    ...(selected ? { kind: selected } : {}),
    cursor: cursors.at(-1) ?? null,
  });

  const shown = scrub ?? position ?? latest;

  return (
    <aside className="stream-history" aria-label="Stream history">
      <header className="row">
        <h2>History</h2>
        <span className="mono">
          {shown.toLocaleString()} / {latest.toLocaleString()}
        </span>
        <Button
          className="open-history"
          size="icon"
          variant="ghost"
          onClick={onClose}
          aria-label="Close history"
        >
          <X />
        </Button>
      </header>
      <div className="seek-line">
        <Button
          variant="ghost"
          size="icon"
          disabled={!latest}
          aria-label="Jump to beginning"
          title="Beginning"
          onClick={() => onSeek(1)}
        >
          <ChevronFirst />
        </Button>
        <input
          type="range"
          aria-label="Seek to message"
          min={latest ? 1 : 0}
          max={latest}
          disabled={!latest}
          value={shown}
          onChange={(event) => setScrub(event.target.valueAsNumber)}
          onPointerUp={(event) => {
            setScrub(undefined);

            onSeek(event.currentTarget.valueAsNumber);
          }}
          onPointerCancel={() => setScrub(undefined)}
          onKeyUp={(event) => {
            if (scrub !== undefined) {
              setScrub(undefined);

              onSeek(event.currentTarget.valueAsNumber);
            }
          }}
        />
        <Button
          variant="ghost"
          size="icon"
          disabled={!latest}
          aria-label="Go to latest"
          title="Latest"
          onClick={() => onSeek()}
        >
          <ChevronLast />
        </Button>
      </div>
      <label className="history-search">
        <Search size={15} />
        <input
          type="search"
          aria-label="Search messages"
          placeholder="Search messages"
          maxLength={128}
          value={term}
          onChange={(event) => {
            setTerm(event.target.value);

            setCursors([]);
          }}
        />
      </label>
      <div className="history-filters">
        {filters.map((filter) => (
          <button
            type="button"
            key={filter.kind}
            aria-pressed={selected === filter.kind}
            onClick={() => {
              setKind(kind === filter.kind ? undefined : filter.kind);

              setCursors([]);
            }}
          >
            {filter.label}
          </button>
        ))}
      </div>
      <div className="history-results" key={cursors.at(-1) ?? selected ?? term}>
        {!page ? (
          <output className="empty">Searching…</output>
        ) : !page.results.length ? (
          <p className="empty">
            {page.problem ??
              (term.trim() ? "No matching messages." : "No entries yet.")}
          </p>
        ) : (
          page.results.map((result) => {
            const Icon =
              filters.find((filter) => filter.kind === result.kind)?.icon ??
              MessageSquare;

            const current = result.number === position;

            const offset = term.trim()
              ? result.excerpt.toLowerCase().indexOf(term.trim().toLowerCase())
              : -1;

            const end = offset + term.trim().length;

            return (
              <button
                type="button"
                key={result.number}
                className="history-hit"
                data-state={result.state}
                aria-current={current ? "location" : undefined}
                onClick={() => onSeek(result.number)}
              >
                <Icon size={14} />
                <time dateTime={new Date(result.at).toISOString()}>
                  {stamp.format(result.at)}
                </time>
                <span className="mono">#{result.number}</span>
                <span className="hit-excerpt">
                  {offset < 0 ? (
                    result.excerpt
                  ) : (
                    <>
                      {result.excerpt.slice(0, offset)}
                      <mark>{result.excerpt.slice(offset, end)}</mark>
                      {result.excerpt.slice(end)}
                    </>
                  )}
                </span>
              </button>
            );
          })
        )}
      </div>
      {(page?.next || cursors.length > 0) && (
        <div className="row history-pages">
          <Button
            variant="ghost"
            disabled={!cursors.length}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            <ArrowLeft />
            Previous
          </Button>
          <Button
            variant="ghost"
            disabled={!page?.next}
            onClick={() => {
              if (page?.next) setCursors([...cursors, page.next]);
            }}
          >
            Next
            <ArrowRight />
          </Button>
        </div>
      )}
    </aside>
  );
}
