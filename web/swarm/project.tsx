import { useMutation, useQuery } from "convex/react";
import {
  Check,
  ChevronsUpDown,
  Eye,
  Folder,
  Pause,
  Play,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { DropdownMenu as Menu } from "radix-ui";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { selectionProblem } from "../../shared/harness.ts";
import { Button } from "@/components/ui/button.tsx";
import { manageProvider } from "@/settings/commands.ts";
import { settingsHref } from "@/settings/sections.ts";
import { Avatar } from "./avatar.tsx";
import { BotEditor } from "./bot-editor.tsx";
import { Chat } from "./chat.tsx";
import { Feed } from "./feed.tsx";
import { AgentFeedActivity } from "./feed/agent-activity.tsx";
import { ProjectOptions } from "./project-options.tsx";
import type { Bot, Project, WorkspaceData } from "./types.ts";
import { useCommand } from "./use-command.ts";

export interface ProjectViewProps {
  token: string;
  project: Project;
  catalog: WorkspaceData["catalog"];
}

export function ProjectView({ token, project, catalog }: ProjectViewProps) {
  const scope = { token, projectId: project._id };
  const members = useQuery(api.projects.members, scope);
  const [previewId, setPreviewId] = useState("operator");
  const setRunning = useMutation(api.projects.setRunning);
  const { run, pending, error } = useCommand();
  const router = useRouter();
  const params = useSearchParams();

  const bots = members?.[0]?.lead
    ? members
    : members?.toSorted((a, b) => Number(b.lead) - Number(a.lead));

  const agentId = params.get("agent");
  const editId = params.get("edit");

  const selectedAgent = agentId
    ? bots?.find((bot) => bot._id === agentId)
    : undefined;

  const actions = useQuery(
    api.algorithm.activity.list,
    selectedAgent ? { ...scope, agentId: selectedAgent._id } : "skip",
  );

  const previewBot =
    previewId === "operator"
      ? undefined
      : bots?.find((bot) => bot._id === previewId);

  const editing = editId ? bots?.find((bot) => bot._id === editId) : undefined;
  const path = `${catalog.root}/${project.directory}`;

  const { harness, models } = catalog;

  const enabled =
    harness &&
    bots?.every(({ lead, profile }) => {
      if (!profile.enabled) return true;

      const role = lead ? harness.orchestrator : harness.agent;

      const model = models.find(
        (item) => item.id === (profile.model ?? role.model),
      );

      return !selectionProblem(model, profile.reasoning ?? "provider-default");
    });

  function select(id?: Bot["_id"]) {
    router.replace(
      id ? `/?project=${project._id}&agent=${id}` : `/?project=${project._id}`,
      { scroll: false },
    );
  }

  if (project.cleanup)
    return (
      <output className="empty">
        {project.cleanup === "delete"
          ? "Deleting project…"
          : "Resetting project…"}
      </output>
    );

  return (
    <section className="project">
      <header className="project-heading">
        <div>
          <h1>{project.name}</h1>
          <button
            type="button"
            className="path"
            disabled={pending}
            title={`Open ${path} in Finder`}
            onClick={() =>
              run(async () => {
                const result = await manageProvider(token, {
                  action: "open-folder",
                  projectId: project._id,
                });

                if (result.failed) throw new Error(result.message);
              }, "Couldn’t open the project folder. Check its location and permissions.")
            }
          >
            <Folder size={14} />
            <span>
              <bdi dir="ltr">{path}</bdi>
            </span>
          </button>
        </div>
        {bots && !selectedAgent && !editing && editId !== "new" && (
          <div className="view-as-group">
            <Menu.Root>
              <Menu.Trigger
                className="view-as-picker"
                data-preview={Boolean(previewBot)}
              >
                {previewBot ? (
                  <>
                    <Avatar
                      name={previewBot.profile.name}
                      size={18}
                      lead={previewBot.lead}
                    />
                    <span className="rail-name">
                      Viewing as @{previewBot.profile.name}
                    </span>
                  </>
                ) : (
                  <>
                    <Eye size={13} />
                    <span>View as</span>
                  </>
                )}
                <ChevronsUpDown size={13} />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content
                  className="switcher-menu view-as-menu"
                  aria-label="View as"
                  align="end"
                  sideOffset={4}
                  collisionPadding={8}
                >
                  <Menu.RadioGroup
                    value={previewBot?._id ?? "operator"}
                    onValueChange={setPreviewId}
                  >
                    <Menu.RadioItem
                      className="switcher-option"
                      value="operator"
                      textValue="Operator"
                    >
                      <Eye size={18} />
                      <span className="rail-name">Operator</span>
                      <Menu.ItemIndicator>
                        <Check size={15} />
                      </Menu.ItemIndicator>
                    </Menu.RadioItem>
                    {bots.length > 0 && (
                      <Menu.Separator className="switcher-separator" />
                    )}
                    {bots.map((bot) => (
                      <Menu.RadioItem
                        key={bot._id}
                        className="switcher-option"
                        value={bot._id}
                        textValue={bot.profile.name}
                      >
                        <Avatar
                          name={bot.profile.name}
                          size={18}
                          lead={bot.lead}
                        />
                        <span className="rail-name">@{bot.profile.name}</span>
                        <small>{bot.lead ? "Orchestrator" : "Agent"}</small>
                        <Menu.ItemIndicator>
                          <Check size={15} />
                        </Menu.ItemIndicator>
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioGroup>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
            {previewBot && (
              <button
                type="button"
                className="view-as-reset"
                aria-label="Operator view"
                title="Operator view"
                onClick={() => setPreviewId("operator")}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}
        <Button
          variant={project.running ? "outline" : "default"}
          disabled={pending || (!project.running && !enabled)}
          onClick={() =>
            run(async () => {
              await setRunning({ ...scope, running: !project.running });
            })
          }
        >
          {project.running ? <Pause /> : <Play />}
          {project.running
            ? "Pause"
            : project.launched
              ? "Resume"
              : "Start project"}
        </Button>
        <ProjectOptions scope={scope} project={project} />
      </header>
      {error && <p role="alert">{error}</p>}
      {bots && !enabled && (
        <div className="notice">
          {catalog.harness ? (
            "Check each bot’s model and reasoning level."
          ) : (
            <Link
              href={settingsHref(
                catalog.models.length ? "harness" : "providers",
                project._id,
              )}
            >
              Configure models to run this swarm
            </Link>
          )}
        </div>
      )}
      {!bots ? (
        <output className="empty">Loading swarm…</output>
      ) : editing || editId === "new" ? (
        <BotEditor
          key={editing?._id ?? "new"}
          scope={scope}
          catalog={catalog}
          bot={editing}
          close={() => select(editing?._id)}
        />
      ) : selectedAgent ? (
        <div className="agent-workspace">
          <Chat
            key={selectedAgent._id}
            scope={scope}
            bot={selectedAgent}
            bots={bots}
            running={project.running}
            configured={Boolean(enabled)}
            onSelect={select}
          />
          <aside
            className="stream agent-activity-panel"
            aria-label={`Feed activity for @${selectedAgent.profile.name}`}
          >
            <header className="ledger-header">
              <h2>Feed activity</h2>
              {actions && <span className="mono">{actions.length}</span>}
            </header>
            <div key={selectedAgent._id} className="ledger-scroll">
              <AgentFeedActivity
                name={selectedAgent.profile.name}
                items={actions}
              />
            </div>
          </aside>
        </div>
      ) : (
        <section className="stream" aria-label="Project feed">
          <Feed
            key={previewBot?._id ?? "operator"}
            scope={scope}
            bots={bots}
            preview={previewBot?._id}
            project={project}
          />
          <nav className="feed-dock" aria-label="Swarm agents">
            {bots.map((bot) => (
              <button
                key={bot._id}
                type="button"
                className="feed-agent"
                aria-label={`Open @${bot.profile.name} activity`}
                data-name={`@${bot.profile.name}`}
                onClick={() => select(bot._id)}
              >
                <Avatar name={bot.profile.name} size={24} lead={bot.lead} />
              </button>
            ))}
          </nav>
        </section>
      )}
    </section>
  );
}
