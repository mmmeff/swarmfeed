import { useMutation } from "convex/react";
import { ArrowRight, Folder, Network } from "lucide-react";
import Link from "next/link";
import { settingsHref } from "@/settings/sections.ts";
import { api } from "../../convex/_generated/api.js";
import { Button } from "@/components/ui/button.tsx";
import { formKeys } from "@/lib/form-keys.ts";
import { ProfileFields, fieldValue, readProfile } from "./profile-fields.tsx";
import type { Project, WorkspaceData } from "./types.ts";
import { useCommand } from "./use-command.ts";

export interface SetupProps {
  token: string;
  catalog: WorkspaceData["catalog"];
  onSelect: (id: Project["_id"]) => void;
  onCancel?: () => void;
}

export function Setup({ token, catalog, onSelect, onCancel }: SetupProps) {
  const create = useMutation(api.projects.create);
  const { run, pending, error } = useCommand();

  return (
    <section className="setup">
      <h1>New project</h1>
      {!catalog.harness && (
        <p className="notice">
          {catalog.models.length ? (
            <Link href={settingsHref("harness")}>Choose models in Harness</Link>
          ) : (
            <Link href={settingsHref("providers")}>Connect a provider</Link>
          )}{" "}
          to create a project.
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();

          const data = new FormData(event.currentTarget);

          run(async () => {
            const id = await create({
              token,
              name: fieldValue(data, "name"),
              directory: fieldValue(data, "directory"),
              goal: fieldValue(data, "goal"),
              orchestrator: readProfile(data),
            });

            onSelect(id);
          });
        }}
      >
        <div className="setup-grid">
          <section>
            <h2>
              <Folder /> Workspace
            </h2>
            <div className="fields">
              <label>
                Project name
                <input
                  onKeyDown={(event) =>
                    formKeys(event, pending ? undefined : onCancel)
                  }
                  name="name"
                  required
                  maxLength={80}
                  placeholder="e.g. Field notes"
                />
              </label>
              <label>
                Project directory
                <input
                  onKeyDown={(event) =>
                    formKeys(event, pending ? undefined : onCancel)
                  }
                  name="directory"
                  required
                  maxLength={96}
                  placeholder="field-notes"
                  autoComplete="off"
                />
                <span className="path">Under {catalog.root}/</span>
              </label>
              <label>
                Project goal
                <textarea
                  onKeyDown={(event) =>
                    formKeys(event, pending ? undefined : onCancel)
                  }
                  name="goal"
                  rows={5}
                  required
                  maxLength={4000}
                  placeholder="What should the swarm accomplish?"
                />
              </label>
              <p className="muted">
                Bots can read, edit and run commands in this folder. Use a
                dedicated folder without secrets.
              </p>
            </div>
          </section>
          <section>
            <h2>
              <Network /> Orchestrator
            </h2>
            <ProfileFields
              catalog={catalog}
              lead
              onCancel={pending ? undefined : onCancel}
            />
          </section>
        </div>
        {error && <p role="alert">{error}</p>}
        <footer className="actions">
          {onCancel && (
            <Button variant="ghost" type="button" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button
            disabled={pending || !catalog.harness}
            size="lg"
            type="submit"
          >
            {pending ? "Creating…" : "Create project"}
            <ArrowRight />
          </Button>
        </footer>
      </form>
    </section>
  );
}
