import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Transcript } from "../transcript.ts";

export class ClaudeStream {
  private readonly stream: Transcript;
  private readonly calls = new Map<number, string>();
  private readonly partial = new Set<string>();
  private readonly summaries = new Set<string>();
  private messageId = "";
  private lastText = "";
  private readonly shells: string[] = [];

  constructor(stream: Transcript) {
    this.stream = stream;
  }

  shellId() {
    return this.shells.shift() ?? crypto.randomUUID();
  }

  observe(message: SDKMessage) {
    const stream = this.stream;

    if (message.type === "stream_event") {
      const event = message.event;

      if (event.type === "message_start") this.messageId = event.message.id;

      if (event.type === "content_block_start") {
        const block = event.content_block;

        if (block.type === "tool_use" || block.type === "server_tool_use") {
          this.calls.set(event.index, block.id);

          stream.startTool(block.id, block.name);
        }
      }

      if (event.type === "content_block_delta") {
        const delta = event.delta;

        if (delta.type === "text_delta") {
          this.partial.add(this.messageId);

          stream.text(delta.text);
        }

        if (delta.type === "thinking_delta") {
          this.summaries.add(this.messageId);

          stream.text(delta.thinking, "reasoning");
        }

        if (delta.type === "input_json_delta") {
          const id = this.calls.get(event.index);

          if (id) stream.arguments(id, delta.partial_json);
        }
      }

      if (event.type === "content_block_stop") {
        this.calls.delete(event.index);

        stream.endText();
      }
    } else if (message.type === "assistant") {
      for (const block of message.message.content) {
        if (block.type === "text") {
          this.lastText = block.text;

          if (!this.partial.has(message.message.id)) stream.text(block.text);

          stream.endText();

          for (const citation of block.citations ?? []) {
            if (citation.type === "web_search_result_location")
              stream.note("context", citation.url);
          }
        } else if (
          block.type === "thinking" &&
          !this.summaries.has(message.message.id)
        ) {
          stream.text(block.thinking, "reasoning");

          stream.endText();
        } else if (
          block.type === "tool_use" ||
          block.type === "server_tool_use"
        ) {
          stream.call(block.id, block.name, block.input);

          if (block.name === "mcp__swarm__shell") this.shells.push(block.id);
        } else if (block.type === "web_search_tool_result") {
          const { content, tool_use_id: id } = block;

          if (Array.isArray(content))
            stream.result(
              id,
              content.length
                ? content.map(({ title, url }) => ({ title, url }))
                : "No results found.",
            );
          else stream.result(id, content.error_code, true);
        } else if ("tool_use_id" in block && "content" in block)
          stream.result(block.tool_use_id, block.content);
      }

      if (message.error) stream.note("error", `Claude Code: ${message.error}`);
    } else if (
      message.type === "user" &&
      typeof message.message.content !== "string"
    ) {
      for (const block of message.message.content) {
        if (block.type === "tool_result") {
          const output =
            Array.isArray(block.content) &&
            block.content.length === 1 &&
            block.content[0]?.type === "text"
              ? block.content[0].text
              : block.content;

          stream.result(block.tool_use_id, output, block.is_error);
        } else if (block.type === "text") stream.note("context", block.text);
      }
    } else if (message.type === "tool_progress") {
      stream.note(
        "status",
        message.description ??
          `${message.tool_name} · ${message.elapsed_time_seconds}s`,
      );
    } else if (message.type === "tool_use_summary")
      stream.note("status", message.summary);
    else if (message.type === "system") {
      if (message.subtype === "init") {
        for (const server of message.mcp_servers)
          if (server.status === "failed")
            stream.note("error", `Could not connect to ${server.name}.`);
      }

      if (
        message.subtype === "informational" ||
        message.subtype === "local_command_output"
      )
        stream.note("status", message.content);

      if (message.subtype === "permission_denied")
        stream.note("error", `${message.tool_name}: ${message.message}`);

      if (message.subtype === "model_refusal_no_fallback")
        stream.note("error", message.content);

      if (message.subtype === "model_refusal_fallback")
        stream.note("status", `Switching to ${message.fallback_model}`);

      if (message.subtype === "task_updated" && message.patch.error)
        stream.note("error", message.patch.error);

      if (message.subtype === "hook_response" && message.output)
        stream.note(
          message.outcome === "error" ? "error" : "status",
          message.output,
        );

      if (message.subtype === "status" && message.compact_error)
        stream.note("error", message.compact_error);

      if (message.subtype === "status" && message.status)
        stream.note(
          "status",
          message.status === "compacting"
            ? "Compacting context"
            : "Waiting for Claude",
        );

      if (message.subtype === "notification")
        stream.note("status", message.text);

      if (
        message.subtype === "task_progress" ||
        message.subtype === "task_started"
      )
        stream.note("status", message.description);

      if (message.subtype === "task_notification")
        stream.note(
          message.status === "failed" ? "error" : "status",
          message.summary,
        );

      if (message.subtype === "api_retry")
        stream.note(
          "status",
          `Provider retry ${message.attempt}: ${message.error}`,
        );

      if (message.subtype === "compact_boundary")
        stream.note("status", "Context compacted");
    } else if (message.type === "result") {
      if (message.subtype !== "success") {
        for (const error of message.errors) stream.note("error", error);
      } else if (message.result && message.result !== this.lastText) {
        if (message.is_error) stream.note("error", message.result);
        else {
          stream.text(message.result);

          stream.endText();
        }
      }
    }
  }
}
