import { useMutation } from "convex/react";
import { api } from "../../convex/_generated/api.js";
import { Button } from "@/components/ui/button.tsx";
import { focusField } from "@/lib/form-keys.ts";
import { ProfileFields, readProfile } from "./profile-fields.tsx";
import type { Bot, Scope, WorkspaceData } from "./types.ts";
import { useCommand } from "./use-command.ts";

export interface BotEditorProps {
  scope: Scope;
  catalog: WorkspaceData["catalog"];
  bot: Bot | undefined;
  close: () => void;
}

export function BotEditor({ scope, catalog, bot, close }: BotEditorProps) {
  const save = useMutation(api.projects.save);
  const { run, pending, error } = useCommand();

  return (
    <form
      className="edit"
      ref={focusField}
      onSubmit={(event) => {
        event.preventDefault();

        const profile = readProfile(new FormData(event.currentTarget));

        run(async () => {
          await save({
            ...scope,
            profile,
            ...(bot ? { agentId: bot._id } : {}),
          });

          close();
        });
      }}
    >
      <h2>{bot ? (bot.lead ? "Edit orchestrator" : "Edit bot") : "New bot"}</h2>
      <ProfileFields
        onCancel={pending ? undefined : close}
        catalog={catalog}
        lead={bot?.lead ?? false}
        {...(bot ? { bot } : {})}
      />
      {!bot?.lead && (
        <p className="muted">Only you can change this bot after saving.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={close}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !catalog.harness}>
          {bot ? "Save changes" : "Create bot"}
        </Button>
      </div>
    </form>
  );
}
