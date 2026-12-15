import { ConvexError } from "convex/values";
import { useState, useTransition } from "react";

export function useCommand() {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");

  function run(
    command: () => Promise<void>,
    failure = "Could not save. Check the host connection.",
  ) {
    setError("");

    start(async () => {
      try {
        await command();
      } catch (cause) {
        const message =
          cause instanceof ConvexError && typeof cause.data === "string"
            ? cause.data
            : failure;

        performance.mark("swarmfeed.command.failed", { detail: message });

        setError(message);
      }
    });
  }

  return { run, pending, error };
}
