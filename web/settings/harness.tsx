import { useMutation } from "convex/react";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { efforts } from "../../shared/providers.ts";
import { Button } from "@/components/ui/button.tsx";
import { fieldValue } from "@/swarm/profile-fields.tsx";
import { useCommand } from "@/swarm/use-command.ts";
import type { GlobalSettingsProps } from "./global-settings.tsx";
import { ModelFields } from "./model-fields.tsx";
import { settingsHref } from "./sections.ts";

export type HarnessProps = Omit<GlobalSettingsProps, "section">;

export function Harness({ token, catalog, projectId }: HarnessProps) {
  const save = useMutation(api.harness.save);
  const [saved, setSaved] = useState(false);
  const { error, pending, run } = useCommand();

  return (
    <main className="surface-raised">
      <div className="core-scroll settings-page">
        <header className="page-header">
          <div>
            <h1>Harness</h1>
            <p className="muted">
              Bots inherit these settings unless you override them in a project.
            </p>
          </div>
          <Button asChild variant="outline">
            <Link href={settingsHref("providers", projectId)}>
              Providers <ArrowRight />
            </Link>
          </Button>
        </header>
        {!catalog.models.length && (
          <p className="notice">
            Connect a provider or add a custom model to configure the harness.
          </p>
        )}
        <form
          key={catalog.harness ? "configured" : "unconfigured"}
          className="overview"
          onChange={() => setSaved(false)}
          onSubmit={(event) => {
            event.preventDefault();

            const data = new FormData(event.currentTarget);

            function selection(role: "orchestrator" | "agent") {
              const value = fieldValue(data, `${role}-reasoning`);
              const reasoning = efforts.find((level) => level === value);

              if (!reasoning) throw new Error("Invalid reasoning level.");

              return { model: fieldValue(data, `${role}-model`), reasoning };
            }

            run(async () => {
              await save({
                token,
                harness: {
                  orchestrator: selection("orchestrator"),
                  agent: selection("agent"),
                  rotate: data.has("rotate"),
                },
              });

              setSaved(true);
            });
          }}
        >
          {(["orchestrator", "agent"] as const).map((role) => (
            <section className="settings-group" key={role}>
              <h2>{role === "orchestrator" ? "Orchestrator" : "Sub-agents"}</h2>
              <div className="model-pair">
                <ModelFields
                  global
                  catalog={catalog}
                  role={role}
                  onChange={() => setSaved(false)}
                />
              </div>
            </section>
          ))}
          <section className="settings-group">
            <h2>Subscription rotation</h2>
            <div className="setting-line">
              <label className="check">
                <input
                  type="checkbox"
                  name="rotate"
                  defaultChecked={catalog.harness?.rotate ?? true}
                  disabled={!catalog.models.length}
                />
                Use another subscription when a usage limit is reached
              </label>
            </div>
            <p className="muted config-note">
              Only Anthropic and Codex connections that support the same model
              and reasoning level can take over. The next account receives the
              turn context.
            </p>
          </section>
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            {saved && <output>Harness saved</output>}
            <Button type="submit" disabled={pending || !catalog.models.length}>
              Save harness
            </Button>
          </div>
        </form>
      </div>
    </main>
  );
}
