import type { ConvexClient } from "convex/browser";
import type { FunctionArgs } from "convex/server";
import { api } from "../convex/_generated/api.js";
import { chunkSize } from "../shared/transcript.ts";
import type { Part } from "../shared/transcript.ts";

type Actor = FunctionArgs<typeof api.transcript.publish>["actor"];

function serialize(value: unknown) {
  return typeof value === "string"
    ? value
    : JSON.stringify(value ?? null, null, 2);
}

function draft(kind: Part["kind"], name?: string) {
  return {
    key: crypto.randomUUID(),
    kind,
    body: "",
    revision: 0,
    state: "running",
    ...(name ? { name } : {}),
  } satisfies Part;
}

export class Transcript {
  private readonly client: ConvexClient;
  private readonly actor: Actor;
  private readonly progress: (() => void) | undefined;
  private readonly secrets = new Set<string>();
  private readonly pending = new Map<string, Part>();
  private readonly tools = new Map<string, Part>();
  private readonly liveOutput = new Set<string>();
  private message: Part | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writes = Promise.resolve(null);
  private failure: Error | undefined;

  constructor(client: ConvexClient, actor: Actor, progress?: () => void) {
    this.client = client;
    this.actor = actor;
    this.progress = progress;

    this.protect(actor.key);
  }

  protect(value: string | undefined) {
    if (value) this.secrets.add(value);
  }

  scrub(body: string) {
    let safe = body;

    for (const secret of this.secrets)
      safe = safe.replaceAll(secret, "[redacted]");

    return safe.replace(/\bBearer\s+[a-z0-9._~+/-]+=*/giu, "Bearer [redacted]");
  }

  private commit() {
    clearTimeout(this.timer);

    this.timer = undefined;

    for (const item of this.pending.values()) {
      const update = {
        ...item,
        body: this.scrub(item.body),
        ...(item.input !== undefined ? { input: this.scrub(item.input) } : {}),
      };

      this.writes = this.writes
        .then(async () => {
          if (this.failure) return null;

          await this.client.mutation(api.transcript.publish, {
            actor: this.actor,
            update,
          });

          this.progress?.();

          return null;
        })
        .catch((error: unknown) => {
          process.stderr.write(
            JSON.stringify({
              event: "transcript.write_failed",
              agentId: this.actor.agentId,
            }) + "\n",
          );

          this.failure = new Error("Transcript write failed.", {
            cause: error,
          });

          return null;
        });
    }

    this.pending.clear();
  }

  private queue(item: Part) {
    item.revision++;

    this.pending.set(item.key, item);

    if (item.state !== "running" || item.revision === 1) this.commit();
    else this.timer ??= setTimeout(() => this.commit(), 65);
  }

  private append(
    item: Part,
    content: string,
    field: "body" | "input" = "body",
  ) {
    let current = item;
    let rest = content;

    while (rest.length) {
      const previous = current[field] ?? "";
      let room = chunkSize - previous.length;

      if (
        room < rest.length &&
        room &&
        /[\uD800-\uDBFF]/u.test(rest.charAt(room - 1))
      )
        room--;

      current[field] = previous + rest.slice(0, room);

      rest = rest.slice(room);

      if (rest.length) {
        current.state = "done";

        this.queue(current);

        current = draft(item.kind, item.name);
      }
    }

    return current;
  }

  note(kind: "context" | "status" | "error", text: string) {
    const item = this.append(draft(kind), text);

    item.state = kind === "error" ? "failed" : "done";

    this.queue(item);
  }

  text(delta: string, kind: "assistant" | "reasoning" = "assistant") {
    if (!delta) return;

    if (this.message?.kind !== kind) this.endText();

    this.message = this.append(this.message ?? draft(kind), delta);

    this.queue(this.message);
  }

  endText() {
    if (!this.message) return;

    this.message.state = "done";

    this.queue(this.message);

    this.message = undefined;
  }

  startTool(id: string, name: string) {
    if (this.tools.has(id)) return;

    this.endText();

    const item = draft("tool", name);

    this.tools.set(id, item);

    this.queue(item);
  }

  arguments(id: string, delta: string) {
    const item = this.tools.get(id);

    if (!item || !delta) return;

    const next = this.append(item, delta, "input");

    this.tools.set(id, next);

    this.queue(next);
  }

  call(id: string, name: string, input: unknown) {
    this.startTool(id, name);

    if (!this.tools.get(id)?.input) this.arguments(id, serialize(input));

    this.commit();
  }

  output(id: string, chunk: string) {
    const item = this.tools.get(id);

    if (!item || !chunk) return undefined;

    this.liveOutput.add(id);

    const next = this.append(item, chunk);

    this.tools.set(id, next);

    this.queue(next);

    return next === item ? undefined : this.flush();
  }

  shellExit(id: string, code: number | null) {
    const item = this.tools.get(id);

    if (item) item.exitCode = code;
  }

  result(id: string, value: unknown, failed = false) {
    const current: Part = this.tools.get(id) ?? draft("tool", "Tool result");
    const streamed = this.liveOutput.delete(id);

    const item =
      streamed && (!failed || current.exitCode !== undefined)
        ? current
        : this.append(current, serialize(value));

    item.state =
      failed || (item.exitCode !== undefined && item.exitCode !== 0)
        ? "failed"
        : "done";

    this.queue(item);

    this.tools.delete(id);
  }

  interrupt() {
    if (this.message) {
      this.message.state = "cancelled";

      this.queue(this.message);

      this.message = undefined;
    }

    for (const item of this.tools.values()) {
      item.state = "cancelled";

      this.queue(item);
    }

    this.tools.clear();

    this.liveOutput.clear();
  }

  async flush() {
    this.commit();

    await this.writes;

    if (this.failure) throw this.failure;
  }
}
