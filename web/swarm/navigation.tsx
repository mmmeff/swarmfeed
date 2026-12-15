import { ArrowLeft, Radio, Settings, X } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button.tsx";
import { sections, settingsHref } from "@/settings/sections.ts";
import type { Section } from "@/settings/sections.ts";
import { Avatar } from "./avatar.tsx";
import { ProjectSwitcher } from "./project-switcher.tsx";
import { Roster } from "./roster.tsx";
import type { Project, WorkspaceData } from "./types.ts";

export interface NavigationProps {
  token: string;
  name: string | undefined;
  data: WorkspaceData | undefined;
  current: Project["_id"] | undefined;
  section: Section | undefined;
  returnHref: Route;
  onClose: () => void;
  onNavigate: () => void;
}

export function Navigation({
  token,
  name,
  data,
  current,
  section,
  returnHref,
  onClose,
  onNavigate,
}: NavigationProps) {
  const params = useSearchParams();
  const feedActive = !params.get("agent") && !params.get("edit");

  const active =
    data?.projects.find((project) => project._id === current) ??
    data?.projects[0];

  const options = data?.catalog;
  const canCreate = Boolean(options?.harness);

  return (
    <aside className="side-gutter">
      <div className="side-inner">
        <div className="nav-header">
          {section ? (
            <>
              <Settings size={17} />
              <strong>Settings</strong>
              <Button variant="ghost" size="icon" asChild>
                <Link
                  href={returnHref}
                  title="Back to projects"
                  aria-label="Back to project navigation"
                  onClick={onNavigate}
                >
                  <ArrowLeft />
                </Link>
              </Button>
            </>
          ) : (
            <>
              <svg
                aria-hidden="true"
                width="18"
                height="18"
                viewBox="0 0 32 32"
                fill="currentColor"
              >
                <path d="M3 9 11 1h18l-8 8zm0 11 8-8h18l-8 8zm0 11 8-8h18l-8 8z" />
              </svg>
              <strong>{name}</strong>
              <Button variant="ghost" size="icon" asChild>
                <Link
                  href={settingsHref("overview", active?._id)}
                  aria-label="Open settings"
                  title="Open settings"
                  onClick={onNavigate}
                >
                  <Settings />
                </Link>
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="compact-close"
            aria-label="Close navigation"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
        <nav
          aria-label={section ? "Settings" : "Workspace"}
          className="nav-pane"
        >
          {!section && data && (
            <>
              <ProjectSwitcher
                active={active}
                selected={current}
                projects={data.projects}
                canCreate={canCreate}
                onNavigate={onNavigate}
              />
              {current && !active?.cleanup && (
                <>
                  <Link
                    href={`/?project=${current}`}
                    onClick={onNavigate}
                    className="rail-row"
                    aria-current={feedActive ? "page" : undefined}
                  >
                    <Radio />
                    <span className="rail-name">Feed</span>
                  </Link>
                  <Roster
                    scope={{ token, projectId: current }}
                    configured={canCreate}
                    onNavigate={onNavigate}
                  />
                </>
              )}
            </>
          )}
          {section &&
            Object.values(sections).map(({ id, icon: Icon, label }) => {
              const count =
                options && (id === "skills" || id === "integrations")
                  ? options[id].length
                  : undefined;

              return (
                <Link
                  aria-current={section === id ? "page" : undefined}
                  key={id}
                  className="rail-row"
                  href={settingsHref(id, active?._id)}
                  onClick={onNavigate}
                >
                  <Icon />
                  <span className="rail-name">{label}</span>
                  {count !== undefined && <span className="mono">{count}</span>}
                </Link>
              );
            })}
        </nav>
        <div className="operator">
          <Avatar name="Operator" size={28} />
          <div>
            <strong>Operator</strong>
            <small>Local workspace</small>
          </div>
        </div>
      </div>
    </aside>
  );
}
