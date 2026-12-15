import { Check, ChevronsUpDown, Plus } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { DropdownMenu as Menu } from "radix-ui";
import { CreateButton } from "@/components/ui/create-button.tsx";
import type { Project } from "./types.ts";

export interface ProjectSwitcherProps {
  active: Project | undefined;
  selected: Project["_id"] | undefined;
  projects: readonly Project[];
  canCreate: boolean;
  onNavigate: () => void;
}

export function ProjectSwitcher({
  active,
  selected,
  projects,
  canCreate,
  onNavigate,
}: ProjectSwitcherProps) {
  const router = useRouter();

  function navigate(href: Route) {
    router.push(href);

    onNavigate();
  }

  if (!projects.length && canCreate)
    return (
      <CreateButton
        label="New project"
        href="/?create=project"
        onNavigate={onNavigate}
      />
    );

  return (
    <Menu.Root>
      <Menu.Trigger
        className="project-switcher"
        disabled={!projects.length}
        aria-label={
          active ? `Switch project (${active.name})` : "No projects yet"
        }
      >
        <span className="switcher-current">
          <small>Project</small>
          <span>
            <span className="rail-name">
              {active?.name ?? "No projects yet"}
            </span>
            {active?.running && <i className="cell" title="Running" />}
          </span>
        </span>
        <ChevronsUpDown size={16} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="switcher-menu"
          aria-label="Projects"
          align="start"
          sideOffset={4}
          collisionPadding={8}
        >
          <Menu.RadioGroup
            value={selected ?? ""}
            onValueChange={(id) => navigate(`/?project=${id}`)}
          >
            {projects.map((option) => (
              <Menu.RadioItem
                key={option._id}
                value={option._id}
                className="switcher-option"
                textValue={option.name}
              >
                <span className="rail-name" title={option.name}>
                  {option.name}
                </span>
                {option.running && <i className="cell" title="Running" />}
                <Menu.ItemIndicator>
                  <Check size={15} />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          {canCreate && (
            <>
              <Menu.Separator className="switcher-separator" />
              <Menu.Item
                className="switcher-option"
                onSelect={() => navigate("/?create=project")}
              >
                <Plus size={15} />
                New project
              </Menu.Item>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
