import { SmilePlus } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";

export const reactionPalette = [
  "👀",
  "👍",
  "🔥",
  "🚀",
  "🎉",
  "✅",
  "🤔",
  "❤️",
] as const;

export interface ReactionPill {
  emoji: string;
  count: number;
  reacted: boolean;
  reactors: readonly string[];
}

export interface ReactionBarProps {
  reactions: readonly ReactionPill[];
  disabled: boolean;
  onToggle: (emoji: string, reacted: boolean) => void;
  palette?: readonly string[];
}

export function ReactionBar({
  reactions,
  disabled,
  onToggle,
  palette = reactionPalette,
}: ReactionBarProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="reaction-bar">
      {reactions.map((item) => {
        const reactors = item.reactors.join(", ");

        return (
          <button
            key={item.emoji}
            type="button"
            className="reaction-pill"
            aria-pressed={item.reacted}
            disabled={disabled}
            data-reactors={reactors}
            aria-label={`React with ${item.emoji}, ${item.count}: ${reactors}`}
            onClick={() => onToggle(item.emoji, !item.reacted)}
          >
            <span className="reaction-emoji" aria-hidden="true">
              {item.emoji}
            </span>
            <span className="reaction-count">{item.count}</span>
          </button>
        );
      })}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className="reaction-add"
            aria-label="Add reaction"
            disabled={disabled}
          >
            <SmilePlus size={15} aria-hidden="true" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="reaction-popover"
            aria-label="Reactions"
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
          >
            {open &&
              palette.map((emoji) => {
                const alreadyReacted = reactions.some(
                  (item) => item.emoji === emoji && item.reacted,
                );

                return (
                  <button
                    key={emoji}
                    type="button"
                    className="reaction-choice"
                    aria-pressed={alreadyReacted}
                    aria-label={`React with ${emoji}`}
                    disabled={disabled}
                    onClick={() => {
                      onToggle(emoji, !alreadyReacted);

                      setOpen(false);
                    }}
                  >
                    {emoji}
                  </button>
                );
              })}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
