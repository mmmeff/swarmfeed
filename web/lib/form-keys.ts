import type { KeyboardEvent } from "react";

export function formKeys(
  event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  cancel?: () => void,
) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return;

  if (event.key === "Escape" && cancel) {
    event.preventDefault();

    cancel();

    return;
  }

  if (
    event.key !== "Enter" ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof HTMLTextAreaElement)
  )
    return;

  if (!event.ctrlKey && !event.metaKey && event.target.enterKeyHint !== "send")
    return;

  event.preventDefault();

  if (!event.repeat)
    event.currentTarget.form
      ?.querySelector<HTMLButtonElement>('button[type="submit"]:enabled')
      ?.click();
}

export function focusField(form: HTMLFormElement | null) {
  form
    ?.querySelector<HTMLElement>(
      "input:not([type=hidden]):not([readonly]):enabled,textarea:enabled",
    )
    ?.focus();
}
