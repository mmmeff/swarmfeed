#!/usr/bin/env -S node --env-file=.env.local
import { ConvexClient } from "convex/browser";
import { api } from "../convex/_generated/api.js";
import { root, secret, server, source } from "./env.ts";
import { work } from "./worker.ts";

async function importHistory(client: ConvexClient, token: string) {
  const more = await client.mutation(api.transcript.importMessages, { token });

  if (more) await importHistory(client, token);
}

async function run() {
  const token = secret("SWARMFEED_HOST_TOKEN");

  if (
    !token ||
    !server.url ||
    !["127.0.0.1", "localhost"].includes(new URL(server.url).hostname)
  )
    throw new Error("Start the runner through the local Swarmfeed host.");

  delete server.env["SWARMFEED_HOST_TOKEN"];

  const client = new ConvexClient(server.url);

  try {
    await client.mutation(api.settings.configure, { token, root, source });

    await importHistory(client, token);

    await client.mutation(api.chat.restore, { token });

    const shutdown = Promise.withResolvers<void>();

    process.on("SIGTERM", () => shutdown.resolve());

    process.on("SIGINT", () => shutdown.resolve());

    const stop = work(client, token);

    process.stderr.write(JSON.stringify({ event: "host.runner.ready" }) + "\n");

    await shutdown.promise;

    await Promise.all([client.mutation(api.chat.restore, { token }), stop()]);
  } finally {
    await client.close();
  }
}

if (import.meta.main) {
  await run();

  process.exit(0);
}
