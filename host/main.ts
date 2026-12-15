#!/usr/bin/env -S node --env-file=.env.local
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { resolve } from "node:path";
import { ConvexClient } from "convex/browser";
import { server } from "./env.ts";
import { provision } from "./local.ts";
import { serveProviders } from "./providers/server.ts";

const mode = process.argv[2];

if (mode !== "dev" && mode !== "start")
  throw new Error("Use bun run dev or bun run start.");

if (
  !server.url ||
  !["127.0.0.1", "localhost"].includes(new URL(server.url).hostname) ||
  !server.env["CONVEX_DEPLOYMENT"]?.startsWith("anonymous:")
)
  throw new Error("Swarmfeed requires a local anonymous Convex deployment.");

const { token: operator, host } = provision(process.cwd(), server.env);

const client = new ConvexClient(server.url);

const providers = await serveProviders(client, host, operator);

const next = spawn(
  "next",
  [mode, "web", "-H", "127.0.0.1", "-p", server.port],
  {
    stdio: "inherit",
    env: {
      ...server.env,
      SWARMFEED_OPERATOR: operator,
      SWARMFEED_PROVIDER_URL: providers.url,
    },
  },
);

const lifetime = new AbortController();

const closing = Promise.withResolvers<void>();

let debounce: NodeJS.Timeout | undefined;

function shutdown() {
  if (lifetime.signal.aborted) return;

  lifetime.abort();

  clearTimeout(debounce);

  closing.resolve();

  if (next.pid && next.exitCode === null && next.signalCode === null)
    next.kill("SIGTERM");
}

function report(event: string, error: unknown) {
  process.stderr.write(
    JSON.stringify({
      event,
      error: error instanceof Error ? error.name : "Unknown error",
    }) + "\n",
  );
}

const nextClosed = Promise.withResolvers<void>();

next.on("error", (error) => {
  report("host.next.failed", error);

  process.exitCode = 1;

  shutdown();
});

next.once("close", (code) => {
  process.exitCode ??= code ?? 0;

  shutdown();

  nextClosed.resolve();
});

process.on("SIGTERM", shutdown);

process.on("SIGINT", shutdown);

function launchRunner() {
  const runner = spawn(
    process.execPath,
    ["--env-file=.env.local", resolve(import.meta.dirname, "runner.ts")],
    { stdio: "inherit", env: { ...server.env, SWARMFEED_HOST_TOKEN: host } },
  );

  const closed = Promise.withResolvers<void>();
  let stopping = false;

  runner.on("error", (error) => report("host.runner.failed", error));

  runner.once("close", (code, signal) => {
    closed.resolve();

    if (stopping || lifetime.signal.aborted) return;

    process.stderr.write(
      JSON.stringify({ event: "host.runner.exited", code, signal }) + "\n",
    );

    if (mode === "start") {
      process.exitCode = 1;

      shutdown();
    }
  });

  return async () => {
    stopping = true;

    if (!runner.kill("SIGTERM")) return closed.promise;

    const timeout = setTimeout(() => runner.kill("SIGKILL"), 5000);

    await closed.promise;

    clearTimeout(timeout);
  };
}

let stopRunner = launchRunner();

let reloading: Promise<void> | undefined;

let pending = false;

async function restart() {
  await stopRunner();

  if (lifetime.signal.aborted) return;

  stopRunner = launchRunner();

  reloading = undefined;

  if (pending) {
    pending = false;

    reload();
  }
}

function reload() {
  if (reloading) {
    pending = true;

    return;
  }

  reloading = restart().catch((error: unknown) => {
    report("host.reload.failed", error);

    process.exitCode = 1;

    shutdown();
  });
}

function watchSource(directory: string) {
  watch(
    resolve(process.cwd(), directory),
    { recursive: true, signal: lifetime.signal },
    (_, filename) => {
      if (
        !filename ||
        !/\.(?:ts|mts|js)$/u.test(filename) ||
        /(?:^|[/\\])[.#~]|\.(?:tmp|temp|swp)\./u.test(filename)
      )
        return;

      clearTimeout(debounce);

      debounce = setTimeout(reload, 250);
    },
  ).on("error", (error) => {
    report("host.watch.failed", error);

    process.exitCode = 1;

    shutdown();
  });
}

try {
  if (mode === "dev") {
    watchSource("host");

    watchSource("shared");
  }

  await closing.promise;
} finally {
  shutdown();

  await (reloading ?? stopRunner());

  providers.close();

  await Promise.all([nextClosed.promise, client.close()]);
}
