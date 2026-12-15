import { setTimeout as delay } from "node:timers/promises";
import { APICallError, StreamProviderError } from "ai";
import { ConvexError } from "convex/values";
import { limits } from "../../shared/swarm.ts";
import type { Transcript } from "../transcript.ts";
import { codexLimit, UsageLimit } from "./limits.ts";

interface Failure {
  overload?: boolean;
  retryable: boolean;
  reason: string;
  retryAfterMs?: number;
}

interface RetryOptions {
  signal: AbortSignal;
  maxAttempts?: number;
  baseMs?: number;
  maxMs?: number;
  canRetry?: (error: unknown) => boolean;
  onRetry?: (info: {
    attempt: number;
    maxRetries: number;
    delayMs: number;
    reason: string;
  }) => void;
}

const maxDelay = 30_000;

const permanent: Failure = {
  retryable: false,
  reason: "Provider request failed",
};

const unavailable =
  /overloaded|temporarily[ _-]unavailable|service[ _-]unavailable|bad[ _-]gateway|gateway[ _-]timeout|internal[ _-]server[ _-]error|try again later/i;

const network =
  /\b(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|fetch failed|socket hang up|terminated)\b/i;

function retryAfter(headers: APICallError["responseHeaders"]) {
  if (!headers) return undefined;

  let after: string | undefined;
  let milliseconds: string | undefined;

  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();

    if (name === "retry-after-ms") milliseconds = value.trim();

    if (name === "retry-after") after = value.trim();
  }

  let ms = Number(milliseconds || undefined);

  if (!Number.isFinite(ms) && after) {
    const seconds = Number(after);

    ms = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(after) - Date.now();
  }

  return Number.isFinite(ms)
    ? Math.min(maxDelay, Math.max(500, Math.round(ms)))
    : undefined;
}

function httpStatus(value: unknown) {
  const status = typeof value === "string" ? Number(value) : value;

  return typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status < 600
    ? status
    : undefined;
}

function providerFailure(error: unknown) {
  const detail =
    typeof error === "object" && error !== null ? error : undefined;

  if (
    error instanceof UsageLimit ||
    error instanceof ConvexError ||
    (detail && "name" in detail && detail.name === "AbortError") ||
    codexLimit(error)
  )
    return permanent;

  const code = detail && "code" in detail ? detail.code : undefined;

  if (code === "ABORT_ERR") return permanent;

  const message =
    detail && "message" in detail && typeof detail.message === "string"
      ? detail.message
      : typeof error === "string"
        ? error
        : "";

  const status =
    (detail && "statusCode" in detail
      ? httpStatus(detail.statusCode)
      : undefined) ??
    (detail && "status" in detail ? httpStatus(detail.status) : undefined) ??
    httpStatus(code) ??
    httpStatus(error) ??
    httpStatus(
      /(?:^|\b(?:HTTP(?:\/\d(?:\.\d)?)?|status(?: code)?|API error)[: ]+)([45]\d\d)\b/i.exec(
        message,
      )?.[1],
    );

  const transientClientError =
    status === 408 || status === 409 || status === 429;

  if (status && status < 500 && !transientClientError) return permanent;

  const api = APICallError.isInstance(error);
  const text = typeof code === "string" ? `${code}: ${message}` : message;
  const overloaded = /overloaded/i.test(text) || status === 529;
  const disconnected = network.test(text);

  const retryable =
    transientClientError ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status !== undefined && status >= 520 && status <= 529) ||
    ((api || StreamProviderError.isInstance(error)) && error.isRetryable) ||
    disconnected ||
    unavailable.test(text);

  if (!retryable) return undefined;

  const reason = overloaded
    ? "Provider overloaded"
    : status === 429
      ? "Provider rate limited"
      : disconnected
        ? "Provider connection interrupted"
        : "Provider temporarily unavailable";

  const retryAfterMs = api ? retryAfter(error.responseHeaders) : undefined;

  return {
    overload: overloaded || status === 503 || status === 429,
    retryable: true,
    reason: status ? `${reason} (HTTP ${status})` : reason,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
}

export function transientFailure(error: unknown) {
  let seen: Set<unknown> | undefined;
  let failure: Failure | undefined;

  while (error !== undefined && error !== null && !seen?.has(error)) {
    const current = providerFailure(error);

    if (current && !current.retryable) return current;

    if (!failure || (current?.overload && !failure.overload)) failure = current;

    if (typeof error !== "object" || !("cause" in error)) break;

    seen ??= new Set();

    seen.add(error);

    error = error.cause;
  }

  return failure ?? permanent;
}

export async function retryBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  {
    signal,
    maxAttempts = 5,
    baseMs = 1_500,
    maxMs = maxDelay,
    canRetry,
    onRetry,
  }: RetryOptions,
) {
  const run: (attempt: number) => Promise<T> = async (attempt) => {
    signal.throwIfAborted();

    try {
      return await operation(attempt);
    } catch (error) {
      signal.throwIfAborted();

      if (attempt >= maxAttempts) throw error;

      const { retryable, reason, retryAfterMs = 0 } = transientFailure(error);

      if (!retryable || canRetry?.(error) === false) throw error;

      const backoff = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
      const jittered = Math.round(backoff * (0.75 + Math.random() * 0.5));
      const delayMs = Math.min(maxMs, Math.max(retryAfterMs, jittered));
      const info = { attempt, maxRetries: maxAttempts - 1, delayMs, reason };

      process.stderr.write(
        JSON.stringify({ event: "provider.retry", ...info }) + "\n",
      );

      onRetry?.(info);

      await delay(delayMs, undefined, { signal });

      return run(attempt + 1);
    }
  };

  return run(1);
}

type Hold = (completion: Promise<unknown>) => void;

class ProviderPace {
  private active = 0;
  private cooldownUntil = 0;
  private penalty = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly waiting = new Set<{
    admit: () => void;
    notify: (remaining: number) => void;
  }>();

  private get capacity() {
    return this.penalty ? 1 : 3;
  }

  private drain() {
    clearTimeout(this.timer);

    if (!this.waiting.size) return;

    const remaining = this.cooldownUntil - Date.now();

    if (remaining > 0) {
      for (const waiter of this.waiting) waiter.notify(remaining);

      this.timer = setTimeout(() => this.drain(), remaining);

      return;
    }

    for (const waiter of this.waiting) {
      if (this.active >= this.capacity) break;

      this.waiting.delete(waiter);

      this.active++;

      waiter.admit();
    }
  }

  private async acquire(stream: Transcript, signal: AbortSignal) {
    signal.throwIfAborted();

    if (
      !this.waiting.size &&
      this.active < this.capacity &&
      Date.now() >= this.cooldownUntil
    ) {
      this.active++;

      return;
    }

    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let announced = 0;

    const waiter = {
      admit: resolve,
      notify: (remaining: number) => {
        if (announced === this.cooldownUntil) return;

        announced = this.cooldownUntil;

        stream.note(
          "status",
          `Provider busy. Waiting ${Math.ceil(remaining / 1000)}s before trying again…`,
        );
      },
    };

    const cancel = () => {
      if (!this.waiting.delete(waiter)) return;

      reject(signal.reason);

      this.drain();
    };

    this.waiting.add(waiter);

    this.drain();

    if (!this.waiting.has(waiter)) return;

    signal.addEventListener("abort", cancel, { once: true });

    const heartbeat = setInterval(() => {
      stream.note("status", "Waiting for a provider slot…");
    }, limits.idleMs / 2);

    try {
      await promise;
    } finally {
      clearInterval(heartbeat);

      signal.removeEventListener("abort", cancel);
    }
  }

  private release(signal: AbortSignal, error?: unknown) {
    this.active--;

    if (!signal.aborted) {
      if (error === undefined) this.penalty = 0;
      else {
        const failure = transientFailure(error);

        if (failure.overload) {
          this.penalty = Math.min(15_000, this.penalty * 2 || 2_000);

          const wait =
            failure.retryAfterMs ??
            Math.round(this.penalty * (0.75 + Math.random() * 0.5));

          this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + wait);
        }
      }
    }

    this.drain();
  }

  async run<T>(
    stream: Transcript,
    signal: AbortSignal,
    operation: (hold: Hold) => Promise<T>,
  ) {
    await this.acquire(stream, signal);

    const pending: { stream?: Promise<unknown> } = {};

    try {
      signal.throwIfAborted();

      const value = await operation((completion) => {
        pending.stream = completion;
      });

      if (pending.stream) {
        const finish = (error?: unknown) => this.release(signal, error);

        void pending.stream.then(finish, finish);
      } else this.release(signal);

      return value;
    } catch (error) {
      process.stderr.write(
        JSON.stringify({ event: "provider.attempt_failed" }) + "\n",
      );

      this.release(signal, error);

      throw error;
    }
  }
}

const providerPace = new Map<string, ProviderPace>();

export function withBackoff<T>(
  stream: Transcript,
  signal: AbortSignal,
  operation: (hold: Hold) => Promise<T>,
  canRetry: (error: unknown) => boolean,
  paceKey = "anthropic",
) {
  const pace = providerPace.get(paceKey) ?? new ProviderPace();

  providerPace.set(paceKey, pace);

  return retryBackoff(() => pace.run(stream, signal, operation), {
    signal,
    canRetry,
    onRetry({ reason, attempt, maxRetries, delayMs }) {
      stream.interrupt();

      stream.note(
        "status",
        `${reason}. Retrying in ${Math.ceil(delayMs / 1000)}s (${attempt}/${maxRetries})…`,
      );
    },
  });
}
