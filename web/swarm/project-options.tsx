import { useMutation } from "convex/react";
import { Ellipsis, RotateCcw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef } from "react";
import { api } from "../../convex/_generated/api.js";
import { Button } from "@/components/ui/button.tsx";
import type { Project, Scope } from "./types.ts";
import { useCommand } from "./use-command.ts";

export interface ProjectOptionsProps {
  project: Project;
  scope: Scope;
}

export function ProjectOptions({ project, scope }: ProjectOptionsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const change = useMutation(api.cleanup.request);
  const router = useRouter();
  const { run, pending, error } = useCommand();

  function confirmChange(action: "delete" | "reset") {
    const message =
      action === "reset"
        ? `Reset ${project.name}? This stops the swarm and clears its feed, messages and work history. Bot settings and files stay in place.`
        : `Delete ${project.name} and its bots, feed and conversations? Files on this computer stay in place.`;

    if (!window.confirm(message)) return;

    const requestId = crypto.randomUUID();

    run(async () => {
      await change({ ...scope, action, requestId });

      dialog.current?.close();

      router.replace(action === "reset" ? `/?project=${project._id}` : "/");
    });
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Project options"
        title="Project options"
        onClick={() => dialog.current?.showModal()}
      >
        <Ellipsis />
      </Button>
      <dialog
        className="project-options"
        ref={dialog}
        aria-label="Project options"
      >
        <h2>{project.name}</h2>
        <p>{project.goal}</p>
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => confirmChange("reset")}
        >
          <RotateCcw />
          Reset project
        </Button>
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => confirmChange("delete")}
        >
          <Trash2 />
          Delete project
        </Button>
        {error && <p role="alert">{error}</p>}
        <Button variant="outline" onClick={() => dialog.current?.close()}>
          Close
        </Button>
      </dialog>
    </>
  );
}
