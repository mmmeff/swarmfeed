import { ChevronsUpDown } from "lucide-react";
import { Popover } from "radix-ui";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ComboboxField } from "./combobox-field.tsx";

export interface SelectOption {
  value: string;
  label: string;
  icon?: ReactNode;
  group?: string;
  meta?: string;
  hint?: string;
  disabledReason?: string;
}

export interface SelectFieldProps {
  id?: string;
  name?: string;
  label?: string;
  "aria-label"?: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  searchable?: boolean;
}

export function SelectField({
  id,
  name,
  label,
  "aria-label": ariaLabel,
  value,
  options,
  onChange,
  placeholder = "Choose an option",
  disabled,
  required,
  searchable = options.length > 8,
}: SelectFieldProps) {
  const uid = useId();
  const triggerId = id ?? uid;
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const selected = options.find((option) => option.value === value);
  const meta = selected?.disabledReason ?? selected?.meta ?? selected?.group;

  return (
    <div className="select-field">
      {label && <label htmlFor={triggerId}>{label}</label>}
      {name && (
        <input type="hidden" name={name} value={value} disabled={disabled} />
      )}
      {required && value === "" && (
        <input
          type="checkbox"
          hidden
          required
          disabled={disabled}
          onInvalid={(event) => {
            event.preventDefault();

            setInvalid(true);

            if (
              event.currentTarget.form?.querySelector(":invalid") ===
              event.currentTarget
            )
              trigger.current?.focus();
          }}
        />
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          id={triggerId}
          ref={trigger}
          type="button"
          className="select-trigger"
          disabled={disabled}
          data-placeholder={selected === undefined}
          aria-label={ariaLabel}
          aria-invalid={invalid && value === ""}
          aria-describedby={`${uid}-value`}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();

              setOpen(true);
            }
          }}
        >
          {selected?.icon}
          <span className="select-value" id={`${uid}-value`}>
            <span className="select-label">
              {selected?.label ?? placeholder}
            </span>
            {meta && <span className="select-meta">{meta}</span>}
          </span>
          <ChevronsUpDown size={15} aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="select-popover"
            aria-labelledby={triggerId}
            align="start"
            sideOffset={5}
            collisionPadding={12}
          >
            <ComboboxField
              triggerId={triggerId}
              options={options}
              value={value}
              searchable={searchable}
              onChange={(next) => {
                setOpen(false);

                setInvalid(false);

                if (next !== value) onChange(next);
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
