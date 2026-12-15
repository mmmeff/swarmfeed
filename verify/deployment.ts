import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseEnv } from "node:util";
import { ConvexClient } from "convex/browser";
import { provision } from "../host/local.ts";

function launch(
  program: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  ready: string,
) {
  const child = spawn(resolve("node_modules/.bin", program), args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });

  const { promise, resolve: started, reject } = Promise.withResolvers<void>();
  const exit = once(child, "exit");

  child.once("error", reject);

  child.once("exit", (code) =>
    reject(new Error(`${program} stopped with ${code} before startup.`)),
  );

  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.includes(ready)) started();
  });

  return {
    ready: promise,
    async stop() {
      child.kill("SIGINT");

      await exit;
    },
  };
}

export async function deployment() {
  const temp = await mkdtemp(join(tmpdir(), "swarmfeed-check-"));

  const dir = join(temp, "app");

  const env = {
    HOME: process.env["HOME"],
    PATH: `${resolve("node_modules/.bin")}:${process.env["PATH"]}`,
    TMPDIR: process.env["TMPDIR"],
    CONVEX_AGENT_MODE: "anonymous",
  };

  await mkdir(dir);

  await Promise.all(
    ["convex", "shared", "package.json", "convex.json"].map((file) =>
      cp(file, join(dir, file), { recursive: true }),
    ),
  );

  await symlink(resolve("node_modules"), join(dir, "node_modules"));

  const backend = launch(
    "convex",
    ["dev", "--typecheck", "disable", "--start", "echo swarmfeed-ready"],
    dir,
    env,
    "swarmfeed-ready",
  );

  const stopBackend = async () => {
    await backend.stop();

    await rm(temp, { recursive: true, force: true });
  };

  try {
    await backend.ready;

    const config = parseEnv(await readFile(join(dir, ".env.local"), "utf8"));

    const url = config["NEXT_PUBLIC_CONVEX_URL"];

    if (!url?.startsWith("http://127.0.0.1:"))
      throw new Error("Expected local Convex.");

    const root = join(temp, "projects");
    const client = new ConvexClient(url);

    return {
      client,
      url,
      root,
      authorize: () => provision(dir, env),
      async stop() {
        await client.close();

        await stopBackend();
      },
    };
  } catch (error) {
    console.error("Disposable Convex startup failed", error);

    await stopBackend();

    throw error;
  }
}
