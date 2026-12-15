import { APICallError } from "ai";
import type { TextStreamPart, ToolSet } from "ai";
import { ConvexError } from "convex/values";
import type { Transcript } from "./transcript.ts";

export function describeFailure(error: unknown) {
  let detail = "";
  const seen = new Set<unknown>();

  while (error !== null && error !== undefined && !seen.has(error)) {
    seen.add(error);

    if (typeof error === "string" || typeof error === "number") {
      const text = String(error).trim();

      if (text && !detail.includes(text)) detail += detail ? `: ${text}` : text;

      break;
    }

    if (typeof error !== "object") break;

    let message =
      "message" in error && typeof error.message === "string"
        ? error.message.trim()
        : "";

    if (error instanceof ConvexError && typeof error.data === "string")
      message = error.data;
    else if (APICallError.isInstance(error))
      message = `Provider request failed${error.statusCode ? ` (HTTP ${error.statusCode})` : ""}. ${message}`;
    else if (!message && "status" in error && typeof error.status === "string")
      message = error.status;

    if (
      "code" in error &&
      (typeof error.code === "string" || typeof error.code === "number")
    ) {
      const code = String(error.code);

      if (!message.includes(code))
        message = message ? `${code}: ${message}` : code;
    }

    if (!message && error instanceof Error) message = error.name;

    if (message && !detail.includes(message))
      detail += detail ? `: ${message}` : message;

    error = "cause" in error ? error.cause : undefined;
  }

  return detail || "No error details were provided.";
}

function providerSearch(part: {
  toolName: string;
  providerExecuted?: boolean;
}) {
  return (
    part.providerExecuted &&
    (part.toolName === "web_search" || part.toolName === "web_search_preview")
  );
}

export function recordPart(stream: Transcript, part: TextStreamPart<ToolSet>) {
  switch (part.type) {
    case "text-delta":
      return stream.text(part.text);
    case "text-end":
      return stream.endText();
    case "reasoning-delta":
      return stream.text(part.text, "reasoning");
    case "reasoning-end":
      return stream.endText();
    case "tool-input-start":
      return stream.startTool(part.id, part.toolName);
    case "tool-input-delta":
      return stream.arguments(part.id, part.delta);
    case "tool-call":
      if (providerSearch(part))
        return stream.startTool(part.toolCallId, part.toolName);

      return stream.call(part.toolCallId, part.toolName, part.input);
    case "tool-result": {
      if (part.preliminary)
        return stream.note(
          "status",
          `${part.toolName}: ${JSON.stringify(part.output)}`,
        );

      const output: unknown = part.output;

      if (providerSearch(part) && output && typeof output === "object") {
        if ("action" in output && output.action)
          stream.call(part.toolCallId, part.toolName, output.action);

        return stream.result(
          part.toolCallId,
          "sources" in output && Array.isArray(output.sources)
            ? output.sources.length
              ? output.sources
              : "No sources returned."
            : "Web search completed.",
        );
      }

      const failed =
        typeof output === "object" &&
        output !== null &&
        "isError" in output &&
        output.isError === true;

      return stream.result(part.toolCallId, output, failed);
    }
    case "tool-error":
      return stream.result(part.toolCallId, describeFailure(part.error), true);
    case "tool-output-denied":
      return stream.result(part.toolCallId, "Permission denied.", true);
    case "tool-approval-request":
      return stream.note(
        "status",
        `Approval requested: ${part.toolCall.toolName}`,
      );
    case "tool-approval-response":
      return stream.note("status", part.approved ? "Approved" : "Denied");
    case "steering-message":
      return stream.note("context", JSON.stringify(part.message.content));
    case "source":
      return stream.note(
        "context",
        part.sourceType === "url" ? part.url : part.title,
      );
    case "file":
      return stream.note(
        "context",
        `Generated file: ${part.file.mediaType}\n${part.file.base64}`,
      );
    case "custom":
      return stream.note("status", part.kind);
    case "abort":
      throw new Error("Turn cancelled.");
    case "error":
      throw part.error;
    case "finish": {
      stream.endText();

      if (
        part.finishReason === "error" ||
        part.finishReason === "content-filter"
      )
        throw new Error(`Provider stopped: ${part.finishReason}.`);

      return;
    }
    case "start":
    case "start-step":
    case "finish-step":
    case "ping":
    case "raw":
    case "reasoning-file":
    case "reasoning-start":
    case "tool-input-end":
    case "text-start":
      return;
  }
}
