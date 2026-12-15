import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ConvexClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { api } from "../../convex/_generated/api.js";
import { command } from "../../shared/provider-commands.ts";
import type { Command } from "../../shared/provider-commands.ts";
import { root, server } from "../env.ts";
import { workspace } from "../sandbox.ts";
import { claudeAuth } from "./claude.ts";
import { accessToken, authorize, complete, revoke } from "./codex.ts";
import { discover } from "./discovery.ts";
import { accountPath, exclusive, hostIdentity, load, save } from "./store.ts";
import type { Credentials } from "./store.ts";

function report(error: unknown) {
  process.stderr.write(
    JSON.stringify({
      event: "provider.failed",
      error: error instanceof Error ? error.name : "Unknown error",
    }) + "\n",
  );
}

export async function serveProviders(
  client: ConvexClient,
  token: string,
  operator: string,
) {
  const hostId = await hostIdentity();

  const pending = new Map<
    string,
    {
      attempt: ReturnType<typeof authorize>;
      expires: number;
      id: string;
      label: string;
    }
  >();

  const stop = new AbortController();

  async function register(id: string, label: string, account: Credentials) {
    const models = await discover(id, account);

    if (!models.length) throw new Error("No available models.");

    const dir = accountPath(id);

    const existing = (
      await client.query(api.providers.list, { token: operator })
    ).some((item) => item.id === id);

    await save(id, account);

    try {
      await client.mutation(api.providers.register, {
        token,
        id,
        label,
        provider: account.type,
        models,
      });
    } catch (error) {
      report(error);

      if (!existing && error instanceof ConvexError)
        await rm(dir, { recursive: true, force: true });

      throw error;
    }

    return { message: `Connected ${label} · ${models.length} models` };
  }

  async function handle(input: Command, origin: string) {
    if (input.action === "open-folder") {
      const { projects } = await client.query(api.projects.list, {
        token: operator,
      });

      const project = projects.find((item) => item._id === input.projectId);

      if (!project || project.cleanup)
        return { failed: true, message: "Project not found." };

      const path = await workspace(root, project.directory);

      await promisify(execFile)(
        process.platform === "darwin" ? "/usr/bin/open" : "/usr/bin/xdg-open",
        [path],
        { timeout: 10000 },
      );

      return { message: "Folder opened." };
    }

    const accounts = await client.query(api.providers.list, {
      token: operator,
    });

    const id = "id" in input && input.id ? input.id : crypto.randomUUID();
    const current = accounts.find((item) => item.id === id);

    if (
      "label" in input &&
      accounts.some(
        (item) =>
          item.id !== id &&
          item.label.toLowerCase() === input.label.toLowerCase(),
      )
    )
      return { failed: true, message: "Choose a unique connection name." };

    if ("id" in input && input.id && !current)
      return { failed: true, message: "Connection not found." };

    if (input.action === "key")
      return register(id, input.label, {
        type: input.provider,
        key: input.key,
      });

    if (input.action === "authorize") {
      if (current && current.provider !== input.provider)
        throw new Error("Provider mismatch.");

      if (input.provider === "anthropic") {
        return exclusive(id, async () => {
          await claudeAuth(id, "login", stop.signal);

          return register(id, input.label, { type: "anthropic" });
        });
      }

      const existing = current ? await load(id) : undefined;

      if (existing && existing.type !== "openai-codex")
        throw new Error("Account mismatch.");

      for (const [state, item] of pending)
        if (item.expires <= Date.now() || id === item.id) pending.delete(state);

      if (pending.size >= 16)
        throw new Error("Too many open sign-in attempts.");

      const attempt = authorize(hostId, `${origin}/auth/callback`, existing);

      pending.set(attempt.state, {
        attempt,
        id,
        label: input.label,
        expires: Date.now() + 600_000,
      });

      return { redirect: attempt.url, message: "Continue with ChatGPT" };
    }

    if (!current) throw new Error("Missing connection.");

    if (input.action === "refresh" && current.provider === "openai-codex")
      await accessToken(id);

    return exclusive(id, async () => {
      const account = await load(id);

      if (input.action === "refresh")
        return register(id, current.label, account);

      for (const [state, item] of pending)
        if (item.id === id) pending.delete(state);

      let confirmed = true;

      if (account.type === "openai-codex")
        confirmed = await revoke(account).catch((error: unknown) => {
          report(error);

          return false;
        });

      if (account.type === "anthropic")
        await claudeAuth(id, "logout", stop.signal);

      await client.mutation(api.providers.update, {
        token,
        id,
        change: { kind: "remove" },
      });

      await rm(accountPath(id), { recursive: true, force: true });

      return {
        message: confirmed
          ? "Connection removed."
          : "Removed locally. Confirm revocation in ChatGPT settings.",
      };
    });
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    const origin = `http://127.0.0.1:${request.socket.localPort}`;

    response.setHeader("Cache-Control", "no-store");

    response.setHeader("Referrer-Policy", "no-referrer");

    if (request.headers.host !== new URL(origin).host) {
      response.writeHead(403).end();

      return;
    }

    const url = new URL(request.url ?? "/", origin);

    if (request.method === "GET" && url.pathname === "/auth/callback") {
      const state = url.searchParams.get("state") ?? "";
      const session = pending.get(state);

      pending.delete(state);

      if (!session || session.expires <= Date.now()) {
        response
          .writeHead(400)
          .end("Sign-in expired. Start again in Providers.");

        return;
      }

      try {
        const account = await complete(session.attempt, url.searchParams);

        await exclusive(session.id, () =>
          register(session.id, session.label, account),
        );

        const destination = new URL(
          "/settings/providers?connected=codex",
          `http://127.0.0.1:${server.port}`,
        ).href;

        response
          .writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; frame-ancestors 'none'",
          })
          .end(
            `<meta http-equiv="refresh" content="0;url=${destination}"><a href="${destination}">Return to Swarmfeed</a>`,
          );
      } catch (error) {
        report(error);

        response
          .writeHead(400)
          .end(
            "ChatGPT sign-in did not complete. Return to Providers and authorize plan use.",
          );
      }

      return;
    }

    if (
      request.method !== "POST" ||
      url.pathname !== "/manage" ||
      request.headers.authorization !== `Bearer ${operator}` ||
      request.headers.origin ||
      Number(request.headers["content-length"] ?? Infinity) > 16000
    ) {
      response.writeHead(403).end();

      return;
    }

    request.setEncoding("utf8");

    let body = "";

    for await (const part of request) body += String(part);

    const input = command.parse(JSON.parse(body));

    const result = await handle(input, origin);

    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(result));
  }

  const listener = createServer((request, response) => {
    void route(request, response).catch((error: unknown) => {
      report(error);

      const message =
        error instanceof ConvexError && typeof error.data === "string"
          ? error.data
          : "Connection failed. Check authorization and provider access, then try again.";

      response
        .writeHead(400, { "Content-Type": "application/json" })
        .end(JSON.stringify({ failed: true, message }));
    });
  });

  listener.listen(0, "127.0.0.1");

  await once(listener, "listening");

  const address = listener.address();

  if (!address || typeof address === "string")
    throw new Error("Could not start provider listener.");

  return {
    url: `http://127.0.0.1:${address.port}/manage`,
    close() {
      stop.abort();

      listener.close();

      listener.closeAllConnections();
    },
  };
}
