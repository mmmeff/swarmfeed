import { Check, Search } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useId, useMemo, useState } from "react";
import type { SelectFieldProps, SelectOption } from "./select-field.tsx";

export interface ComboboxFieldProps extends Pick<
  SelectFieldProps,
  "options" | "value" | "onChange"
> {
  triggerId: string;
  searchable: boolean;
}

function revealOption(node: HTMLButtonElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

function matchingOptions(options: readonly SelectOption[], query: string) {
  const filter = query.toLowerCase().trim();

  const matches = filter
    ? options.filter((option) =>
        `${option.group ?? ""} ${option.label} ${option.value} ${option.meta ?? ""}`
          .toLowerCase()
          .includes(filter),
      )
    : options;

  const groups = Array.from(Map.groupBy(matches, (option) => option.group));

  const enabled = groups.flatMap(([, items]) =>
    items.filter((option) => !option.disabledReason),
  );

  return { groups, enabled };
}

export function ComboboxField({
  triggerId,
  options,
  value,
  onChange,
  searchable,
}: ComboboxFieldProps) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<string | undefined>(value);

  const { groups, enabled } = useMemo(
    () => matchingOptions(options, query),
    [options, query],
  );

  const index = Math.max(
    0,
    enabled.findIndex((option) => option.value === cursor),
  );

  const active = enabled[index];

  function optionId(option: SelectOption) {
    return `${id}-${encodeURIComponent(option.value)}`;
  }

  function navigate(event: KeyboardEvent) {
    if (!active || event.nativeEvent.isComposing) return;

    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown": {
        const step = event.key === "ArrowUp" ? -1 : 1;

        setCursor(enabled.at((index + step) % enabled.length)?.value);

        break;
      }
      case "Home":
      case "End":
        if (searchable) return;

        setCursor(enabled.at(event.key === "Home" ? 0 : -1)?.value);

        break;
      case " ":
      case "Enter":
        if (searchable && event.key === " ") return;

        onChange(active.value);

        break;
      default:
        return;
    }

    event.preventDefault();
  }

  const activeId = active && optionId(active);

  const listboxProps = {
    id,
    role: "listbox",
    "aria-labelledby": triggerId,
    "aria-activedescendant": searchable ? undefined : activeId,
    tabIndex: searchable ? -1 : 0,
    onKeyDown: navigate,
  };

  function optionProps(option: SelectOption) {
    return {
      id: optionId(option),
      role: "option",
      tabIndex: -1,
      disabled: Boolean(option.disabledReason),
      "aria-selected": option.value === value,
      "data-highlighted": option === active || undefined,
      ref: option === active ? revealOption : undefined,
    };
  }

  return (
    <>
      {searchable && (
        <div className="select-search">
          <Search size={15} aria-hidden="true" />
          <input
            role="combobox"
            aria-label="Search options"
            aria-controls={id}
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            placeholder="Search…"
            autoComplete="off"
            value={query}
            onKeyDown={navigate}
            onChange={(event) => {
              event.stopPropagation();

              setQuery(event.currentTarget.value);

              setCursor(event.currentTarget.value ? undefined : value);
            }}
          />
        </div>
      )}
      <div {...listboxProps} className="select-list">
        {groups.map(([group, items]) => (
          <fieldset key={group ?? ""} aria-label={group}>
            {group && (
              <div className="select-group" aria-hidden="true">
                {group}
              </div>
            )}
            {items.map((option) => (
              <button
                type="button"
                {...optionProps(option)}
                key={option.value}
                className="switcher-option select-option"
                onPointerMove={(event) => {
                  if (
                    event.pointerType === "mouse" &&
                    option !== active &&
                    !option.disabledReason
                  )
                    setCursor(option.value);
                }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onChange(option.value)}
              >
                {option.icon}
                <span className="select-label">{option.label}</span>
                {option.hint && <small>{option.hint}</small>}
                {(option.disabledReason || option.meta) && (
                  <span className="select-meta">
                    {option.disabledReason ?? option.meta}
                  </span>
                )}
                {option.value === value && (
                  <Check
                    className="select-check"
                    size={16}
                    aria-hidden="true"
                  />
                )}
              </button>
            ))}
          </fieldset>
        ))}
      </div>
      {groups.length === 0 && (
        <output className="select-empty">No matches</output>
      )}
    </>
  );
}
