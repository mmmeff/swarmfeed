import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import type { Bot } from "./types.ts";

export interface SkillPickerProps {
  skills: string[];
  initial: Bot["profile"]["skills"];
}

export function SkillPicker({ skills, initial }: SkillPickerProps) {
  const [selection, setSelection] = useState(initial ?? null);
  const enabled = selection ?? skills;

  function toggle(name: string, checked: boolean) {
    const next = checked
      ? [...enabled, name]
      : enabled.filter((skill) => skill !== name);

    setSelection(next.length === skills.length ? null : next);
  }

  return (
    <fieldset className="skill-picker">
      <legend>Skills</legend>
      {selection === null && (
        <input type="hidden" name="allSkills" value="true" />
      )}
      <div className="row skill-actions">
        <small>
          {selection === null
            ? "All, including new skills"
            : `${enabled.length} of ${skills.length} enabled`}
        </small>
        <div className="actions">
          <Button
            type="button"
            variant="ghost"
            aria-label="Enable all skills"
            disabled={selection === null}
            onClick={() => setSelection(null)}
          >
            Enable all
          </Button>
          <Button
            type="button"
            variant="ghost"
            aria-label="Disable all skills"
            disabled={selection?.length === 0}
            onClick={() => setSelection([])}
          >
            Disable all
          </Button>
        </div>
      </div>
      <div className="choices">
        {skills.map((name) => (
          <label key={name}>
            <input
              type="checkbox"
              name="skills"
              value={name}
              checked={selection === null || selection.includes(name)}
              onChange={(event) => toggle(name, event.target.checked)}
            />
            {name}
          </label>
        ))}
        {!skills.length && <small>The skills library is empty.</small>}
      </div>
    </fieldset>
  );
}
