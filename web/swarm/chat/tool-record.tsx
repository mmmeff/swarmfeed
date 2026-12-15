import { ChevronRight, Wrench } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { ChunkText } from "@/components/ui/chunk-text.tsx";
import { Markdown } from "../markdown.tsx";
import type { StreamItem } from "../types.ts";

export interface ToolRecordProps {
  item: StreamItem;
  icon: LucideIcon;
  focused: boolean;
  fresh: boolean;
}

const states = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

const commandPrefix =
  /^\s*\{\s*"command"\s*:\s*"((?:[^"\\\p{Cc}]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)/u;

const partialCommand =
  /^\s*\{\s*(?:"command"|(?:"(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?$)/u;

const escape = String.fromCharCode(27);

const ansi = new RegExp(`${escape}\\[[0-9;?]*[ -/]*[@-~]`, "gu");

function fenced(language: "bash" | "json", code: string) {
  let length = 3;

  for (const run of code.matchAll(/`{3,}/gu))
    length = Math.max(length, run[0].length + 1);

  const fence = "`".repeat(length);

  return `${fence}${language}\n${code}\n${fence}`;
}

function formatInput(input: string, shell: boolean, expanded: boolean) {
  if (!input || (!shell && !expanded)) return { preview: input };

  const prefix = shell && commandPrefix.exec(input);
  let value: unknown;

  try {
    value = JSON.parse(prefix ? `"${prefix[1]}"` : input);
  } catch (cause) {
    performance.mark("swarmfeed.tool.input.incomplete", {
      detail: cause instanceof Error ? cause.name : "Unknown",
    });
  }

  if (shell) {
    const command =
      typeof value === "string"
        ? value
        : value &&
            typeof value === "object" &&
            "command" in value &&
            typeof value.command === "string"
          ? value.command
          : partialCommand.test(input)
            ? ""
            : input;

    return {
      preview: command.trim().replace(/\s+/gu, " "),
      markdown: expanded && command ? fenced("bash", command) : undefined,
    };
  }

  return {
    preview: input,
    markdown:
      value === undefined
        ? undefined
        : fenced("json", JSON.stringify(value, null, 2)),
  };
}

export function ToolRecord({
  item,
  icon: Icon,
  focused,
  fresh,
}: ToolRecordProps) {
  const { state, input = "", body, exitCode, at, updated } = item;
  const label = states[state];
  const tool = item.name?.replace(/^mcp__swarm__/u, "");
  const shell = tool === "shell";
  const live = state === "running";

  const [expanded, setExpanded] = useState(
    focused || live || state === "failed",
  );

  const [wasFocused, setWasFocused] = useState(focused);

  if (focused !== wasFocused) {
    setWasFocused(focused);

    if (focused) setExpanded(true);
  }

  const { preview, markdown } = useMemo(
    () => formatInput(input, shell, expanded),
    [input, shell, expanded],
  );

  const cleanOutput = expanded ? body.replace(ansi, "") : "";

  return (
    <details
      className="tool-record"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        {shell ? (
          <strong className="tool-prompt">$</strong>
        ) : (
          <>
            <Wrench size={16} />
            <strong>{tool}</strong>
          </>
        )}
        <span className="tool-preview">
          <ChunkText text={preview} fresh={fresh} />
        </span>
        <span className="tool-state">
          <Icon size={13} />
          {exitCode === undefined
            ? label
            : exitCode === null
              ? "Interrupted"
              : `Exit ${exitCode}`}
        </span>
        {!live && state !== "cancelled" && (
          <span className="mono tool-duration">
            {((updated - at) / 1000).toFixed(1)}s
          </span>
        )}
        <ChevronRight size={14} className="expand" />
      </summary>
      {expanded && preview && (
        <div className="tool-section">
          {markdown ? (
            <Markdown body={markdown} live={live} fresh={fresh} />
          ) : (
            <pre>
              <ChunkText text={input} fresh={fresh} />
            </pre>
          )}
        </div>
      )}
      {cleanOutput && (
        <div className="tool-section tool-output">
          <strong>{state === "failed" ? "Error" : "Output"}</strong>
          <pre>
            <ChunkText text={cleanOutput} fresh={fresh} />
          </pre>
        </div>
      )}
    </details>
  );
}
