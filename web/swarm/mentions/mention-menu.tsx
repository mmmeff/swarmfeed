import { Popover } from "radix-ui";
import type {
  ChangeEvent,
  KeyboardEvent,
  RefObject,
  SyntheticEvent,
} from "react";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Avatar } from "../avatar.tsx";
import type { Bot } from "../types.ts";
import type { MentionMatch } from "./mention-query.ts";
import {
  findMention,
  insertMention,
  matchMentionBots,
} from "./mention-query.ts";

interface MentionComposerOptions {
  bots: readonly Bot[];
  body: string;
  setBody: (body: string) => void;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
}

interface MentionMenuProps {
  id: string;
  anchor: RefObject<HTMLTextAreaElement | null>;
  candidates: readonly Bot[];
  activeIndex: number;
  select: (bot: Bot) => void;
}

function revealOption(option: HTMLButtonElement | null) {
  option?.scrollIntoView({ block: "nearest" });
}

function MentionMenu({
  id,
  anchor,
  candidates,
  activeIndex,
  select,
}: MentionMenuProps) {
  const listboxProps = { id, role: "listbox", "aria-label": "Tag an agent" };

  function optionProps(index: number) {
    const selected = index === activeIndex;

    return {
      id: `${id}-${index}`,
      role: "option",
      tabIndex: -1,
      "aria-selected": selected,
      ref: selected ? revealOption : undefined,
    };
  }

  return (
    <Popover.Root open>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          {...listboxProps}
          className="mention-menu"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {candidates.map((bot, index) => (
            <button
              key={bot._id}
              {...optionProps(index)}
              type="button"
              className="mention-option"
              onMouseDown={(event) => {
                event.preventDefault();

                select(bot);
              }}
            >
              <Avatar name={bot.profile.name} size={20} lead={bot.lead} />
              <strong>@{bot.profile.name}</strong>
              <small>{bot.lead ? "Orchestrator" : bot.activity}</small>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function useMentionComposer({
  bots,
  body,
  setBody,
  textareaRef,
}: MentionComposerOptions) {
  const id = useId();
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const ref = textareaRef ?? fallbackRef;
  const [caret, setCaret] = useState(0);
  const [index, setIndex] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<MentionMatch>();
  const match = findMention(body, caret);

  const dismissed =
    dismissedAt &&
    dismissedAt.start === match?.start &&
    dismissedAt.query === match.query;

  const candidates =
    match && !dismissed ? matchMentionBots(bots, match.query) : [];

  const activeIndex = Math.min(index, candidates.length - 1);
  const active = candidates[activeIndex];

  function trackCaret({ currentTarget }: SyntheticEvent<HTMLTextAreaElement>) {
    const { selectionStart, selectionEnd, value } = currentTarget;
    const position = selectionStart === selectionEnd ? selectionStart : 0;

    if (position === caret && value === body) return;

    setCaret(position);

    setDismissedAt(undefined);

    setIndex(0);
  }

  function select(bot: Bot) {
    const textarea = ref.current;

    if (!match || !textarea) return;

    const next = insertMention(body, match, bot.profile.name);

    flushSync(() => {
      setBody(next.text);

      setCaret(next.caret);

      setIndex(0);
    });

    textarea.setSelectionRange(next.caret, next.caret);

    textarea.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!active || event.nativeEvent.isComposing) return false;

    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const step = event.key === "ArrowDown" ? 1 : -1;

        setIndex((activeIndex + step + candidates.length) % candidates.length);

        break;
      }
      case "Enter":
      case "Tab":
        select(active);

        break;
      case "Escape":
        setDismissedAt(match);

        break;
      default:
        return false;
    }

    event.preventDefault();

    return true;
  }

  return {
    textareaProps: {
      ref,
      value: body,
      "aria-autocomplete": "list" as const,
      "aria-controls": active ? id : undefined,
      "aria-activedescendant": active ? `${id}-${activeIndex}` : undefined,
      onChange(event: ChangeEvent<HTMLTextAreaElement>) {
        setBody(event.currentTarget.value);

        trackCaret(event);
      },
      onFocus: trackCaret,
      onBlur: () => setCaret(0),
      onClick: trackCaret,
      onKeyUp: trackCaret,
      onSelect: trackCaret,
    },
    onKeyDown,
    menu: active && (
      <MentionMenu
        id={id}
        anchor={ref}
        candidates={candidates}
        activeIndex={activeIndex}
        select={select}
      />
    ),
  };
}
