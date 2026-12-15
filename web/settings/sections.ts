import {
  Blocks,
  BookOpen,
  Cpu,
  SlidersHorizontal,
  Plug,
  Settings2,
} from "lucide-react";

export const sections = {
  overview: {
    id: "overview",
    label: "Overview",
    icon: SlidersHorizontal,
    href: "/settings",
  },
  providers: {
    id: "providers",
    label: "Providers",
    icon: Plug,
    href: "/settings/providers",
  },
  harness: {
    id: "harness",
    label: "Harness",
    icon: Settings2,
    href: "/settings/harness",
  },
  models: {
    id: "models",
    label: "Custom models",
    icon: Cpu,
    href: "/settings/models",
  },
  skills: {
    id: "skills",
    label: "Skills library",
    icon: BookOpen,
    href: "/settings/skills",
  },
  integrations: {
    id: "integrations",
    label: "MCP servers",
    icon: Blocks,
    href: "/settings/mcp",
  },
} as const;

export type Section = keyof typeof sections;

export function settingsHref(section: Section, projectId?: string) {
  return {
    pathname: sections[section].href,
    query: projectId ? { project: projectId } : {},
  };
}
