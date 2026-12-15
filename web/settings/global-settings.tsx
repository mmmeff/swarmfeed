import { useQuery } from "convex/react";
import { ChevronRight, Pencil } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { credentialFor, resourceName } from "../../shared/settings.ts";
import type { Resource } from "../../shared/settings.ts";
import { Button } from "@/components/ui/button.tsx";
import { CreateButton } from "@/components/ui/create-button.tsx";
import type { Project, WorkspaceData } from "@/swarm/types.ts";
import { Providers } from "./providers.tsx";
import { Harness } from "./harness.tsx";
import { Editor } from "./editor.tsx";
import { SkillsLibrary } from "./skills-library.tsx";
import { sections, settingsHref } from "./sections.ts";
import type { Section } from "./sections.ts";

export interface GlobalSettingsProps {
  token: string;
  catalog: WorkspaceData["catalog"];
  section: Section;
  projectId: Project["_id"] | undefined;
}

const kinds = {
  models: {
    kind: "model",
    singular: "model",
    description: "OpenAI-compatible endpoints available to every project.",
  },
  skills: {
    kind: "skill",
    singular: "skill",
    description:
      "Bots choose which instructions to load. New bots have access to all skills unless you limit them in their profile.",
  },
  integrations: {
    kind: "mcp",
    singular: "MCP server",
    description:
      "Selected servers supply tools outside the project sandbox. Only add trusted endpoints.",
  },
} as const;

export function GlobalSettings({
  token,
  catalog,
  section,
  projectId,
}: GlobalSettingsProps) {
  const config = useQuery(
    api.settings.list,
    section === "providers" || section === "harness" ? "skip" : { token },
  );

  const [editing, setEditing] = useState<Resource | "new">();

  if (section === "providers")
    return <Providers token={token} projectId={projectId} catalog={catalog} />;

  if (section === "harness")
    return <Harness token={token} projectId={projectId} catalog={catalog} />;

  const current = section === "overview" ? undefined : kinds[section];

  const items = config?.entries.filter(
    (entry): entry is Exclude<Resource, { kind: "skill" }> =>
      entry.kind !== "skill" && entry.kind === current?.kind,
  );

  const credentials = new Map<string, boolean>();

  if (config && !current) {
    for (const item of config.entries) {
      const binding = credentialFor(item, config.bindings);

      if (binding) credentials.set(binding.variable, binding.ready);
    }
  }

  const missing = Array.from(credentials)
    .filter(([, ready]) => !ready)
    .map(([name]) => name);

  return (
    <>
      <main className="surface-raised">
        <div className="core-scroll settings-page">
          <header className="page-header">
            <div>
              <h1>{current ? sections[section].label : "Global settings"}</h1>
              <p className="muted">
                {current?.description ??
                  "All projects on this host share these options. Each bot uses its own selection."}
              </p>
            </div>
            {current && (
              <CreateButton
                label={`New ${current.singular}`}
                onClick={() => setEditing("new")}
              />
            )}
          </header>
          {!config ? (
            <output className="empty">Loading configuration…</output>
          ) : !current ? (
            <div className="overview">
              <section className="settings-group">
                <h2>Harness defaults</h2>
                {(["orchestrator", "agent"] as const).map((role) => (
                  <Link
                    key={role}
                    className="setting-line"
                    href={settingsHref("harness", projectId)}
                  >
                    <strong>
                      {role === "agent" ? "Sub-agents" : "Orchestrator"}
                    </strong>
                    <code>
                      {catalog.harness
                        ? `${catalog.harness[role].model} · ${catalog.harness[role].reasoning}`
                        : "Not configured"}
                    </code>
                    <ChevronRight size={15} />
                  </Link>
                ))}
              </section>
              <section className="settings-group">
                <h2>Available to bots</h2>
                {Object.values(sections).map(({ id, icon: Icon, label }) =>
                  id === "overview" || id === "harness" ? null : (
                    <Link
                      href={settingsHref(id, projectId)}
                      className="setting-line"
                      key={id}
                    >
                      <Icon size={17} />
                      <strong>{label}</strong>
                      {id === "skills" || id === "integrations" ? (
                        <span className="mono count">{catalog[id].length}</span>
                      ) : null}
                      <ChevronRight size={15} />
                    </Link>
                  ),
                )}
              </section>
              <section className="settings-group">
                <h2>Host</h2>
                <div className="setting-line">
                  <strong>Project root</strong>
                  <code>{catalog.root}</code>
                </div>
                <div className="setting-line">
                  <strong>Credentials</strong>
                  <span>
                    {credentials.size
                      ? `${credentials.size - missing.length} of ${credentials.size} configured`
                      : "No keys required"}
                  </span>
                </div>
                {missing.length ? (
                  <p className="notice">
                    Set {missing.join(" or ")} in <code>.env.local</code> for
                    the providers you use, then restart the host.
                  </p>
                ) : null}
              </section>
            </div>
          ) : current.kind === "skill" ? (
            <SkillsLibrary
              skills={config.entries.filter((entry) => entry.kind === "skill")}
              onEdit={setEditing}
            />
          ) : (
            <>
              <section
                className="resource-list"
                aria-label={sections[section].label}
              >
                {items?.map((item) => {
                  const name = resourceName(item);
                  const binding = credentialFor(item, config.bindings);

                  return (
                    <article className="resource-line" key={name}>
                      <div className="resource-info">
                        <div className="row">
                          <strong>{name}</strong>
                        </div>
                        <code>
                          {item.kind === "model" ? item.baseURL : item.url}
                        </code>
                      </div>
                      <div className="binding">
                        <i
                          className={
                            binding && !binding.ready ? "cell missing" : "cell"
                          }
                        />
                        {binding
                          ? binding.ready
                            ? "Key configured"
                            : "Key missing"
                          : "No key"}
                        {binding && <code>{binding.variable}</code>}
                      </div>
                      <div className="actions">
                        <Button
                          variant="outline"
                          onClick={() => setEditing(item)}
                          aria-label={`Edit ${name}`}
                        >
                          <Pencil />
                          Edit
                        </Button>
                      </div>
                    </article>
                  );
                })}
                {!items?.length && (
                  <p className="empty">
                    No {sections[section].label.toLowerCase()} configured.
                  </p>
                )}
              </section>
              <p className="muted config-note">
                The host supplies credentials to matching endpoints. Bind a key
                through <code>SWARMFEED_CONFIG</code> in <code>.env.local</code>
                .
              </p>
            </>
          )}
        </div>
      </main>
      {editing && current && config && (
        <Editor
          key={editing === "new" ? "new" : resourceName(editing)}
          token={token}
          kind={current.kind}
          label={current.singular}
          original={editing === "new" ? null : editing}
          entries={config.entries}
          close={() => setEditing(undefined)}
        />
      )}
    </>
  );
}
