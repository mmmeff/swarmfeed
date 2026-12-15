"use client";

import { useQuery } from "convex/react";
import { ChevronRight, Home, PanelLeft, Settings } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { Button } from "@/components/ui/button.tsx";
import { GlobalSettings } from "@/settings/global-settings.tsx";
import { sections, settingsHref } from "@/settings/sections.ts";
import type { Section } from "@/settings/sections.ts";
import { Navigation } from "./navigation.tsx";
import { ProjectView } from "./project.tsx";
import { Setup } from "./setup.tsx";
import { SpendReadout } from "./spend/spend-readout.tsx";

export interface WorkspaceProps {
  token: string;
  section?: Section;
}

export function Workspace({ token, section }: WorkspaceProps) {
  const name = useQuery(api.app.name);
  const data = useQuery(api.projects.list, { token });
  const [nav, setNav] = useState<"auto" | "open" | "closed">("auto");
  const search = useSearchParams();
  const router = useRouter();

  const project =
    data?.projects.find((item) => item._id === search.get("project")) ??
    data?.projects[0];

  const creating = !project || search.get("create") === "project";
  const returnHref = project ? (`/?project=${project._id}` as const) : "/";

  const title = section
    ? sections[section].label
    : creating
      ? "New project"
      : project.name;

  function toggle() {
    const open =
      nav === "open" ||
      (nav === "auto" && window.matchMedia("(min-width: 64rem)").matches);

    setNav(open ? "closed" : "open");
  }

  return (
    <div className="shell-frame" data-nav={nav}>
      <Navigation
        token={token}
        name={name}
        data={data}
        current={creating ? undefined : project._id}
        section={section}
        returnHref={returnHref}
        onClose={() => setNav("closed")}
        onNavigate={() => {
          if (window.matchMedia("(max-width: 63.99rem)").matches)
            setNav("auto");
        }}
      />
      <header className="top-bar">
        <Button
          size="icon"
          variant="ghost"
          onClick={toggle}
          title="Toggle navigation"
          aria-label="Toggle navigation"
        >
          <PanelLeft />
        </Button>
        <nav className="crumbs" aria-label="Breadcrumb">
          <Link href="/" aria-label="Home">
            <Home size={14} />
          </Link>
          <ChevronRight />
          <span className="parent-crumb">
            {section ? "Settings" : "Projects"}
          </span>
          <ChevronRight className="parent-crumb" />
          <strong aria-current="page">{data ? title : name}</strong>
        </nav>
        {section ? (
          <Button asChild variant="ghost">
            <Link href={returnHref}>Back to projects</Link>
          </Button>
        ) : (
          <Button asChild variant="ghost">
            <Link href={settingsHref("overview", project?._id)}>
              <Settings />
              Global settings
            </Link>
          </Button>
        )}
      </header>
      {section && data ? (
        <GlobalSettings
          key={section}
          section={section}
          token={token}
          catalog={data.catalog}
          projectId={project?._id}
        />
      ) : (
        <main className="surface-raised">
          <div className="core-scroll" key={creating ? "create" : project._id}>
            {!data ? (
              <output className="empty">Connecting to host…</output>
            ) : creating ? (
              <Setup
                token={token}
                catalog={data.catalog}
                onSelect={(id) => router.push(`/?project=${id}`)}
                {...(project
                  ? { onCancel: () => router.push(returnHref) }
                  : {})}
              />
            ) : (
              <ProjectView
                token={token}
                catalog={data.catalog}
                project={project}
              />
            )}
          </div>
        </main>
      )}
      {data && (
        <footer className="status-bar">
          <span>
            <i className="cell" />
            Local host
          </span>
          <span>
            {data.projects.filter((item) => item.running).length} running
          </span>
          <span className="default-readout">
            {data.catalog.harness ? (
              `Orchestrator: ${data.catalog.harness.orchestrator.model}`
            ) : (
              <Link
                href={settingsHref(
                  data.catalog.models.length ? "harness" : "providers",
                  project?._id,
                )}
              >
                Configure models
              </Link>
            )}
          </span>
          {project && (
            <SpendReadout
              token={token}
              project={project}
              catalog={data.catalog}
            />
          )}
        </footer>
      )}
    </div>
  );
}
