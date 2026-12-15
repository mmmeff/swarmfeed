import { useState } from "react";
import { efforts } from "../../shared/providers.ts";
import { resolveSelection } from "../../shared/harness.ts";
import { SelectField } from "@/components/ui/select-field.tsx";
import type { SelectOption } from "@/components/ui/select-field.tsx";
import type { Bot, WorkspaceData } from "@/swarm/types.ts";

export type ModelFieldsProps = {
  catalog: WorkspaceData["catalog"];
  role: "orchestrator" | "agent";
  onChange?: () => void;
} & (
  { global: true } | { global?: false; profile: Bot["profile"] | undefined }
);

const reasoning = {
  "provider-default": { label: "Provider default", hint: "Model decides" },
  none: { label: "Off", hint: "No reasoning" },
  minimal: { label: "Minimal", hint: "Fastest" },
  low: { label: "Low", hint: "Quick tasks" },
  medium: { label: "Medium", hint: "Balanced" },
  high: { label: "High", hint: "Complex tasks" },
  xhigh: { label: "Extra high", hint: "Deeper analysis" },
  max: { label: "Maximum", hint: "Most compute" },
};

export function ModelFields(props: ModelFieldsProps) {
  const { catalog, role, global } = props;
  const defaults = catalog.harness?.[role];
  const title = role === "orchestrator" ? "Orchestrator" : "Sub-agent";

  const [model, setModel] = useState(
    global ? (defaults?.model ?? "") : (props.profile?.model ?? ""),
  );

  const [effort, setEffort] = useState<string>(
    global
      ? (defaults?.reasoning ?? "provider-default")
      : (props.profile?.reasoning ?? ""),
  );

  const selected = catalog.models.find(
    (item) => item.id === (model || defaults?.model),
  );

  const inherited =
    defaults &&
    resolveSelection(defaults, { model: model || null }, catalog.models);

  const prefix = global ? `${role}-` : "";

  const available = efforts.filter(
    (value) =>
      value === "provider-default" ||
      !selected?.levels ||
      selected.levels.includes(value),
  );

  const models: SelectOption[] = [];
  const levels: SelectOption[] = [];

  if (!global && defaults) {
    models.push({ value: "", label: `Inherit — ${defaults.model}` });
  }

  if (!global && inherited)
    levels.push({
      value: "",
      label: `Inherit — ${reasoning[inherited.reasoning].label}`,
    });

  if (model && !selected)
    models.push({ value: model, label: model, disabledReason: "Unavailable" });

  for (const item of catalog.models)
    models.push({
      value: item.id,
      label: item.label || item.id,
      group: item.connection ? item.provider : "Custom",
    });

  for (const level of available)
    levels.push({ value: level, ...reasoning[level] });

  return (
    <>
      <SelectField
        label={global ? `${title} model` : "Provider / model"}
        name={`${prefix}model`}
        value={model}
        options={models}
        placeholder={
          catalog.models.length ? "Choose a model" : "No models available"
        }
        disabled={!catalog.models.length || (!global && !defaults)}
        required={global === true}
        searchable
        onChange={(value) => {
          setModel(value);

          const next = catalog.models.find(
            (item) => item.id === (value || defaults?.model),
          );

          if (next?.levels && !next.levels.some((level) => level === effort))
            setEffort(global ? "provider-default" : "");

          props.onChange?.();
        }}
      />
      <SelectField
        label={global ? `${title} reasoning` : "Reasoning level"}
        name={`${prefix}reasoning`}
        value={
          levels.some((option) => option.value === effort)
            ? effort
            : "provider-default"
        }
        options={levels}
        disabled={!selected}
        searchable={false}
        onChange={(value) => {
          setEffort(value);

          props.onChange?.();
        }}
      />
      {defaults && !selected && (
        <small className="model-note">
          Reconnect this provider or choose another model.
        </small>
      )}
      {selected?.connection === "openai-codex" && (
        <small className="model-note">
          Using ChatGPT plan ·{" "}
          <a
            href="https://chatgpt.com/settings/usage"
            target="_blank"
            rel="noreferrer"
          >
            Manage usage
          </a>
        </small>
      )}
    </>
  );
}
