import { useState } from "react";
import { efforts } from "../../shared/providers.ts";
import { ModelFields } from "@/settings/model-fields.tsx";
import { formKeys } from "@/lib/form-keys.ts";
import { Avatar } from "./avatar.tsx";
import { SkillPicker } from "./skill-picker.tsx";
import type { Bot, WorkspaceData } from "./types.ts";

export type ProfileFieldsProps = {
  catalog: WorkspaceData["catalog"];
  bot?: Bot;
  lead: boolean;
  onCancel: (() => void) | undefined;
};

export function fieldValue(data: FormData, key: string) {
  const value = data.get(key);

  if (typeof value !== "string") throw new Error(`Missing ${key} field`);

  return value;
}

export function readProfile(data: FormData) {
  return {
    name: fieldValue(data, "handle"),
    persona: fieldValue(data, "persona"),
    model: fieldValue(data, "model") || null,
    reasoning: efforts.find((level) => level === data.get("reasoning")) ?? null,
    skills: data.has("allSkills")
      ? null
      : data.getAll("skills").filter((value) => typeof value === "string"),
    integrations: data
      .getAll("integrations")
      .filter((value) => typeof value === "string"),
    enabled: !data.has("disabled"),
  };
}

export function ProfileFields({
  catalog,
  bot,
  lead,
  onCancel,
}: ProfileFieldsProps) {
  const profile = bot?.profile;
  const [name, setName] = useState(profile?.name ?? (lead ? "Atlas" : ""));

  return (
    <div className="fields">
      <div className="handle-row">
        <Avatar name={name || "Swarmfeed"} size={42} lead={lead} />
        <label>
          Bot name
          <input
            onKeyDown={(event) => formKeys(event, onCancel)}
            name="handle"
            maxLength={32}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Finch"
            autoComplete="off"
          />
        </label>
      </div>
      <label>
        Persona
        <textarea
          onKeyDown={(event) => formKeys(event, onCancel)}
          name="persona"
          maxLength={2000}
          required
          rows={3}
          defaultValue={
            profile?.persona ??
            (lead
              ? "Break down the goal, build a small swarm and keep the operator informed. Ask for evidence before calling work done."
              : "")
          }
          placeholder="Expertise, judgment and tone of voice"
        />
      </label>
      <ModelFields
        catalog={catalog}
        role={lead ? "orchestrator" : "agent"}
        profile={profile}
      />
      <SkillPicker skills={catalog.skills} initial={profile?.skills} />
      <fieldset>
        <legend>MCP integrations</legend>
        <div className="choices">
          {catalog.integrations.map((item) => (
            <label key={item}>
              <input
                type="checkbox"
                name="integrations"
                value={item}
                defaultChecked={profile?.integrations.includes(item) ?? false}
              />
              {item}
            </label>
          ))}
          {!catalog.integrations.length && (
            <span className="muted">None configured on this host.</span>
          )}
        </div>
      </fieldset>
      {bot && !lead && (
        <label className="check">
          <input
            name="disabled"
            type="checkbox"
            defaultChecked={!bot.profile.enabled}
          />{" "}
          Disable bot
        </label>
      )}
    </div>
  );
}
