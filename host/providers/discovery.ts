import type { Infer } from "convex/values";
import { z } from "zod";
import { efforts } from "../../shared/providers.ts";
import type { connection } from "../../shared/providers.ts";
import { amount, referencePricing } from "../usage.ts";
import { claudeModels } from "./claude.ts";
import type { Credentials } from "./store.ts";

export const endpoints = {
  "vercel-gateway": "https://ai-gateway.vercel.sh/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

const identifier = z.string().trim().min(1).max(160);

const openai = z.object({
  models: z.array(
    z.object({
      slug: identifier,
      display_name: z.string(),
      visibility: z.string(),
      supported_reasoning_levels: z
        .array(z.object({ effort: z.string() }))
        .optional(),
    }),
  ),
});

const compatible = z.object({
  data: z.array(
    z.object({
      id: identifier,
      name: z.string().optional(),
      type: z.string().optional(),
      tags: z.array(z.string()).optional(),
      supported_parameters: z.array(z.string()).optional(),
      pricing: z.unknown().optional(),
    }),
  ),
});

const rates = z.record(z.string(), z.unknown());

function tokenPricing(value: unknown, gateway: boolean) {
  const result = rates.safeParse(value);

  if (!result.success) return undefined;

  const input = amount(result.data[gateway ? "input" : "prompt"]);
  const output = amount(result.data[gateway ? "output" : "completion"]);

  if (input === undefined || output === undefined) return undefined;

  const cacheRead = amount(result.data["input_cache_read"]);
  const cacheWrite = amount(result.data["input_cache_write"]);

  return {
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  };
}

async function request(url: string, key?: string) {
  const response = await fetch(url, {
    ...(key === undefined
      ? {}
      : { headers: { authorization: `Bearer ${key}` } }),
    redirect: "error",
    signal: AbortSignal.timeout(key === undefined ? 3_000 : 20_000),
  });

  if (!response.ok)
    throw new Error(`Provider rejected the request (${response.status}).`);

  return response;
}

async function subscriptionPricing(provider: "openai" | "anthropic") {
  const prices = new Map<string, ReturnType<typeof tokenPricing>>();

  try {
    const response = await request(`${endpoints.openrouter}/models`);

    const { data } = compatible.parse(await response.json());

    const prefix = `${provider}/`;

    for (const model of data) {
      if (model.id.startsWith(prefix))
        prices.set(
          model.id.slice(prefix.length),
          tokenPricing(model.pricing, false),
        );
    }
  } catch (error) {
    process.stderr.write(
      JSON.stringify({
        event: "openrouter.pricing_unavailable",
        error: error instanceof Error ? error.name : "Unknown error",
      }) + "\n",
    );
  }

  return prices;
}

type Model = Infer<typeof connection>["models"][number];

function setPricing(model: Model, pricing: Model["pricing"]) {
  if (pricing) model.pricing = pricing;

  return model;
}

export async function discover(id: string, account: Credentials) {
  if (account.type === "anthropic") {
    const [models, prices] = await Promise.all([
      claudeModels(id),
      subscriptionPricing("anthropic"),
    ]);

    for (const model of models)
      setPricing(model, referencePricing(model.slug, prices));

    return models;
  }

  if (account.type === "openai-codex") {
    if (!account.tokens) throw new Error("Reconnect ChatGPT first.");

    const [response, prices] = await Promise.all([
      request("https://api.openai.com/v1/models", account.tokens.access),
      subscriptionPricing("openai"),
    ]);

    const { models } = openai.parse(await response.json());

    return models
      .filter((model) => model.visibility === "list")
      .map((model) =>
        setPricing(
          {
            slug: model.slug,
            label: model.display_name.slice(0, 140),
            efforts: efforts.filter((level) =>
              model.supported_reasoning_levels
                ? model.supported_reasoning_levels.some(
                    (item) => item.effort === level,
                  )
                : ["low", "medium", "high"].includes(level),
            ),
          },
          referencePricing(model.slug, prices),
        ),
      );
  }

  const gateway = account.type === "vercel-gateway";
  const base = endpoints[account.type];

  if (gateway)
    await (await request(`${base}/credits`, account.key)).body?.cancel();

  const response = await request(
    `${base}/models${gateway ? "" : "/user"}`,
    account.key,
  );

  const { data } = compatible.parse(await response.json());

  return data
    .filter((model) =>
      gateway
        ? model.type === "language" &&
          (!model.tags || model.tags.includes("tool-use"))
        : model.supported_parameters?.includes("tools"),
    )
    .map((model) => {
      const reasoning = gateway
        ? model.tags?.includes("reasoning")
        : model.supported_parameters?.includes("reasoning");

      return setPricing(
        {
          slug: model.id,
          label: (model.name ?? model.id).slice(0, 140),
          efforts: efforts.filter(
            (level) =>
              reasoning && ["low", "medium", "high", "xhigh"].includes(level),
          ),
        },
        tokenPricing(model.pricing, gateway),
      );
    });
}
