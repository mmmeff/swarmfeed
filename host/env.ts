import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { Infer } from "convex/values";
import type { inventory } from "../shared/settings.ts";

const label = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/u);

const endpoint = z.url().refine((value) => {
  const url = new URL(value);

  return (
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  );
});

const credential = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]*$/u)
  .optional();

const schema = z.strictObject({
  models: z
    .array(
      z.strictObject({
        provider: label,
        model: z.string().trim().min(1).max(120),
        baseURL: endpoint,
        keyEnv: credential,
      }),
    )
    .max(32)
    .default([]),
  skills: z.record(label, z.string().trim().min(1).max(8000)).default({
    implement:
      "Inspect the project first. Make a focused change and verify it with the project's own checks. Report the files and results.",
    review:
      "Review changes for regressions and edge cases. Cite paths and concrete findings in the feed. Do not edit files during a review.",
    plan: "Split the goal into independent outcomes. Describe a concrete result and how to check it.",
  }),
  integrations: z
    .record(label, z.strictObject({ url: endpoint, tokenEnv: credential }))
    .default({}),
});

const raw = process.env["SWARMFEED_CONFIG"];

const config = schema.parse(raw ? JSON.parse(raw) : {});

export const root = resolve(
  process.env["SWARMFEED_ROOT"] ?? join(homedir(), "Swarmfeed"),
);

const models = new Map(
  config.models.map((model) => [`${model.provider}/${model.model}`, model]),
);

if (
  models.size !== config.models.length ||
  Object.keys(config.integrations).length > 16 ||
  Object.keys(config.skills).length > 64
)
  throw new Error(
    "Check duplicate models or excess skills and integrations in SWARMFEED_CONFIG.",
  );

export function secret(name: string | undefined) {
  return name ? process.env[name]?.trim() : undefined;
}

export const source: Infer<typeof inventory> = {
  entries: [
    ...config.models.map(({ provider, model, baseURL }) => ({
      kind: "model" as const,
      provider,
      model,
      baseURL,
    })),
    ...Object.entries(config.skills).map(([name, instructions]) => ({
      kind: "skill" as const,
      name,
      instructions,
    })),
    ...Object.entries(config.integrations).map(([name, server]) => ({
      kind: "mcp" as const,
      name,
      url: server.url,
    })),
  ],
  bindings: [
    ...config.models.flatMap(({ provider, baseURL, keyEnv }) =>
      keyEnv
        ? [
            {
              kind: "model" as const,
              name: provider,
              url: baseURL,
              variable: keyEnv,
              ready: Boolean(secret(keyEnv)),
            },
          ]
        : [],
    ),
    ...Object.entries(config.integrations).flatMap(([name, server]) =>
      server.tokenEnv
        ? [
            {
              kind: "mcp" as const,
              name,
              url: server.url,
              variable: server.tokenEnv,
              ready: Boolean(secret(server.tokenEnv)),
            },
          ]
        : [],
    ),
  ],
};

export const server = {
  url: process.env.NEXT_PUBLIC_CONVEX_URL,
  port: process.env["PORT"] ?? "3000",
  env: process.env,
};
