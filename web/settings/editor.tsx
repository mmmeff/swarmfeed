import { useMutation } from "convex/react";
import { X } from "lucide-react";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import type { Resource } from "../../shared/settings.ts";
import { Button } from "@/components/ui/button.tsx";
import { focusField, formKeys } from "@/lib/form-keys.ts";
import { fieldValue } from "@/swarm/profile-fields.tsx";
import { useCommand } from "@/swarm/use-command.ts";

export interface EditorProps {
  token: string;
  kind: Resource["kind"];
  label: string;
  original: Resource | null;
  entries: Resource[];
  close: () => void;
}

function readEntry(kind: Resource["kind"], data: FormData) {
  const name = fieldValue(data, "name");

  if (kind === "model") {
    return {
      kind,
      provider: name,
      model: fieldValue(data, "model"),
      baseURL: fieldValue(data, "url"),
    };
  }

  return kind === "skill"
    ? {
        kind,
        name,
        description: fieldValue(data, "description"),
        instructions: fieldValue(data, "instructions"),
      }
    : { kind, name, url: fieldValue(data, "url") };
}

export function Editor({
  token,
  kind,
  label,
  original,
  entries,
  close,
}: EditorProps) {
  const change = useMutation(api.settings.change);
  const { run, pending, error } = useCommand();
  const [removing, setRemoving] = useState(false);

  const [endpoint, setEndpoint] = useState(
    original?.kind === "model"
      ? original.baseURL
      : original?.kind === "mcp"
        ? original.url
        : "",
  );

  const providers = new Map(
    entries
      .filter((entry) => entry.kind === "model")
      .map((entry) => [entry.provider, entry.baseURL]),
  );

  const name = original?.kind === "model" ? original.provider : original?.name;

  return (
    <aside className="inspector" aria-label="Configuration details">
      <header className="row">
        <h2>
          {original ? "Edit" : "New"} {label}
        </h2>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Close details"
          onClick={close}
        >
          <X />
        </Button>
      </header>
      <form
        className="fields"
        ref={focusField}
        onSubmit={(event) => {
          event.preventDefault();

          const data = new FormData(event.currentTarget);

          run(async () => {
            await change({
              token,
              change: {
                action: "save",
                entry: readEntry(kind, data),
                original,
              },
            });

            close();
          });
        }}
      >
        <label>
          {kind === "model" ? "Provider" : "Name"}
          <input
            onKeyDown={(event) => formKeys(event, pending ? undefined : close)}
            name="name"
            required
            maxLength={48}
            autoComplete="off"
            defaultValue={name}
            readOnly={Boolean(original)}
            list={kind === "model" ? "providers" : undefined}
            onChange={(event) => {
              const url = providers.get(event.target.value);

              if (kind === "model" && url) setEndpoint(url);
            }}
          />
        </label>
        {kind === "model" && (
          <>
            <datalist id="providers">
              {Array.from(providers.keys(), (provider) => (
                <option value={provider} key={provider}>
                  {provider}
                </option>
              ))}
            </datalist>
            <label>
              Model ID
              <input
                onKeyDown={(event) =>
                  formKeys(event, pending ? undefined : close)
                }
                name="model"
                required
                maxLength={120}
                defaultValue={original?.kind === "model" ? original.model : ""}
                readOnly={Boolean(original)}
              />
            </label>
          </>
        )}
        {kind === "skill" ? (
          <>
            <label>
              When to use
              <input
                onKeyDown={(event) =>
                  formKeys(event, pending ? undefined : close)
                }
                name="description"
                maxLength={240}
                defaultValue={
                  original?.kind === "skill" ? original.description : ""
                }
                placeholder="Optional guidance for bots"
              />
            </label>
            <label>
              Instructions
              <textarea
                onKeyDown={(event) =>
                  formKeys(event, pending ? undefined : close)
                }
                name="instructions"
                required
                maxLength={8000}
                rows={12}
                defaultValue={
                  original?.kind === "skill" ? original.instructions : ""
                }
              />
            </label>
          </>
        ) : (
          <label>
            {kind === "model" ? "Base URL" : "Server URL"}
            <input
              onKeyDown={(event) =>
                formKeys(event, pending ? undefined : close)
              }
              type="url"
              name="url"
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              required
              maxLength={500}
            />
            <small>
              {kind === "model"
                ? "OpenAI-compatible API root"
                : "Streamable HTTP endpoint"}
              . Use HTTPS or localhost.
            </small>
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <Button variant="ghost" type="button" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : `Save ${label}`}
          </Button>
        </div>
      </form>
      {original && (
        <div className="remove-row">
          {removing ? (
            <>
              <p>Remove this {label} from all projects?</p>
              <div className="actions">
                <Button onClick={() => setRemoving(false)} variant="ghost">
                  Keep
                </Button>
                <Button
                  disabled={pending}
                  onClick={() =>
                    run(async () => {
                      await change({
                        token,
                        change: { action: "remove", entry: original },
                      });

                      close();
                    })
                  }
                >
                  Confirm removal
                </Button>
              </div>
            </>
          ) : (
            <Button variant="link" onClick={() => setRemoving(true)}>
              Remove {label}
            </Button>
          )}
        </div>
      )}
    </aside>
  );
}
