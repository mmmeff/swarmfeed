import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";

const directory = resolve(".convex", "providers");

const auth = z.discriminatedUnion("type", [
  z.object({ type: z.literal("anthropic") }),
  z.object({
    type: z.enum(["openrouter", "vercel-gateway"]),
    key: z.string().min(1),
  }),
  z.object({
    type: z.literal("openai-codex"),
    clientId: z.string(),
    subject: z.string(),
    tokens: z
      .object({
        access: z.string(),
        refresh: z.string(),
        identity: z.string(),
        expires: z.number(),
        scopes: z.string(),
      })
      .optional(),
  }),
]);

export type Credentials = z.infer<typeof auth>;

export function accountPath(id: string) {
  return join(directory, z.uuid().parse(id));
}

export async function hostIdentity() {
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const file = join(directory, "host-id");

  if (!existsSync(file))
    await writeFile(file, randomUUID(), { flag: "wx", mode: 0o600 });

  return `urn:uuid:${z.uuid().parse(await readFile(file, "utf8"))}`;
}

export async function save(id: string, record: Credentials) {
  const dir = accountPath(id);

  await mkdir(dir, { recursive: true, mode: 0o700 });

  const temp = join(dir, `${randomUUID()}.tmp`);

  await writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });

  await rename(temp, join(dir, "credentials.json"));
}

export async function load(id: string) {
  return auth.parse(
    JSON.parse(
      await readFile(join(accountPath(id), "credentials.json"), "utf8"),
    ),
  );
}

const locks = new Map<string, Promise<void>>();

export async function exclusive<T>(id: string, execute: () => Promise<T>) {
  const previous = locks.get(id);
  const { promise, resolve: release } = Promise.withResolvers<void>();

  locks.set(id, promise);

  await previous;

  try {
    return await execute();
  } finally {
    release();

    if (locks.get(id) === promise) locks.delete(id);
  }
}
