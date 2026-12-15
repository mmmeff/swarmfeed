import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api.js";
import { Button } from "@/components/ui/button.tsx";
import type { Bot, Scope } from "../types.ts";
import { useCommand } from "../use-command.ts";
import { PrivateComposer } from "./private-composer.tsx";

export interface ChatFooterProps {
  scope: Scope;
  bot: Bot;
  running: boolean;
  configured: boolean;
  onSend: () => void;
}

export function ChatFooter({
  scope,
  bot,
  running,
  configured,
  onSend,
}: ChatFooterProps) {
  const retry = useMutation(api.chat.retry);
  const resume = useMutation(api.members.resume);
  const { run, pending, error } = useCommand();
  const disabled = !configured || !bot.profile.enabled;

  const notice = !configured
    ? "Configure a model to steer this agent."
    : !bot.profile.enabled
      ? "Enable this agent to send messages."
      : !running
        ? "Messages wait until the project starts."
        : null;

  return (
    <footer className="chat-footer">
      {bot.error && (
        <div role="alert">
          {bot.error}
          <Button
            variant="link"
            disabled={!running || disabled || pending}
            onClick={() =>
              run(async () => {
                await resume({ ...scope, agentId: bot._id });
              })
            }
          >
            Resume
          </Button>
        </div>
      )}
      {bot.chatError && (
        <div role="alert">
          {bot.chatError}
          <Button
            variant="link"
            disabled={!running || disabled || pending}
            onClick={() =>
              run(async () => {
                await retry({ ...scope, agentId: bot._id });
              })
            }
          >
            Retry
          </Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <PrivateComposer
        scope={scope}
        agentId={bot._id}
        lead={bot.lead}
        name={bot.profile.name}
        disabled={disabled}
        onSend={onSend}
      />
      {notice && <small>{notice}</small>}
    </footer>
  );
}
