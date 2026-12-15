import type { LanguageModelUsage, ProviderMetadata } from "ai";
import type { Infer } from "convex/values";
import type { pricing } from "../shared/providers.ts";
import type { spend } from "../shared/swarm.ts";

export type Usage = Omit<Infer<typeof spend>, "turns">;

type Rates = Infer<typeof pricing>;

function perMillion(
  input: number,
  output: number,
  cacheRead?: number,
  cacheWrite?: number,
) {
  return {
    input: input / 1_000_000,
    output: output / 1_000_000,
    ...(cacheRead === undefined ? {} : { cacheRead: cacheRead / 1_000_000 }),
    ...(cacheWrite === undefined ? {} : { cacheWrite: cacheWrite / 1_000_000 }),
  } satisfies Rates;
}

const reference = new Map([
  ["gpt-6.3-astra", perMillion(8, 40, 0.4, 10)],
  ["gpt-6.2-astra", perMillion(8, 40, 0.4, 10)],
  ["gpt-6.2-sol", perMillion(2, 10, 0.1, 2.5)],
  ["gpt-6.1-sol", perMillion(2, 10, 0.1, 2.5)],
  ["gpt-6.1-terra", perMillion(1, 5, 0.05, 1.25)],
  ["gpt-6-astra", perMillion(10, 50, 1, 12.5)],
  ["gpt-6-sol", perMillion(2, 10, 0.2, 2.5)],
  ["gpt-6-luna", perMillion(0.1, 0.5, 0.01, 0.125)],
  ["gpt-5.6-sol", perMillion(5, 30, 0.5, 6.25)],
  ["gpt-5.6-terra", perMillion(2, 12, 0.2, 2.5)],
  ["gpt-5.6-luna", perMillion(0.2, 1.2, 0.02, 0.25)],
  ["gpt-5.5", perMillion(5, 30, 0.5)],
  ["gpt-5.5-pro", perMillion(30, 180)],
  ["gpt-5.4", perMillion(2.5, 15, 0.25)],
  ["gpt-5.4-pro", perMillion(30, 180)],
  ["gpt-5.4-mini", perMillion(0.75, 4.5, 0.075)],
  ["gpt-5.4-nano", perMillion(0.2, 1.25, 0.02)],
  ["gpt-5.3-codex", perMillion(1.75, 14, 0.175)],
  ["gpt-5.2-codex", perMillion(1.75, 14, 0.175)],
  ["gpt-5.2", perMillion(1.75, 14, 0.175)],
  ["gpt-5.2-pro", perMillion(21, 168)],
  ["gpt-5.1-codex-mini", perMillion(0.25, 2, 0.025)],
  ["gpt-5.1-codex-max", perMillion(1.25, 10, 0.125)],
  ["gpt-5.1-codex", perMillion(1.25, 10, 0.125)],
  ["gpt-5.1", perMillion(1.25, 10, 0.125)],
  ["gpt-5-codex", perMillion(1.25, 10, 0.125)],
  ["gpt-5-mini", perMillion(0.25, 2, 0.025)],
  ["gpt-5-nano", perMillion(0.05, 0.4, 0.005)],
  ["gpt-5", perMillion(1.25, 10, 0.125)],
  ["gpt-4.1", perMillion(2, 8, 0.5)],
  ["gpt-4.1-mini", perMillion(0.4, 1.6, 0.1)],
  ["gpt-4.1-nano", perMillion(0.1, 0.4, 0.025)],
  ["gpt-4o", perMillion(2.5, 10, 1.25)],
  ["gpt-4o-mini", perMillion(0.15, 0.6, 0.075)],
  ["o3", perMillion(2, 8, 0.5)],
  ["o4-mini", perMillion(1.1, 4.4, 0.275)],
  ["claude-opus-4", perMillion(15, 75, 1.5, 18.75)],
  ["claude-opus-4.1", perMillion(15, 75, 1.5, 18.75)],
  ["claude-opus-4.5", perMillion(5, 25, 0.5, 6.25)],
  ["claude-opus-4.6", perMillion(5, 25, 0.5, 6.25)],
  ["claude-opus-4.7", perMillion(5, 25, 0.5, 6.25)],
  ["claude-opus-4.8", perMillion(5, 25, 0.5, 6.25)],
  ["claude-opus-5", perMillion(5, 25, 0.5, 6.25)],
  ["claude-opus-5.5", perMillion(4, 20, 0.2, 5)],
  ["claude-sonnet-4", perMillion(3, 15, 0.3, 3.75)],
  ["claude-sonnet-4.5", perMillion(3, 15, 0.3, 3.75)],
  ["claude-sonnet-4.6", perMillion(3, 15, 0.3, 3.75)],
  ["claude-sonnet-5", perMillion(2, 10, 0.2, 2.5)],
  ["claude-sonnet-5.5", perMillion(2, 10, 0.1, 2.5)],
  ["claude-haiku-4", perMillion(1, 5, 0.1, 1.25)],
  ["claude-haiku-4.5", perMillion(1, 5, 0.1, 1.25)],
  ["claude-haiku-5.5", perMillion(0.1, 0.5, 0.01, 0.125)],
  ["claude-fable-5", perMillion(10, 50, 1, 12.5)],
  ["claude-fable-5.1", perMillion(10, 50, 0.25, 12.5)],
  ["claude-fable-5.2", perMillion(8, 40, 0.2, 10)],
  ["claude-mythos-5", perMillion(10, 50, 1, 12.5)],
  ["claude-mythos-5.1", perMillion(10, 50, 0.25, 12.5)],
  ["claude-mythos-5.2", perMillion(8, 40, 0.2, 10)],
]);

function pricingSlug(model: string) {
  return model
    .replace(/^(?:openai(?:-codex)?|anthropic)\//, "")
    .replace(/\[1m\]$/, "")
    .replace(/-\d{4}-?\d{2}-?\d{2}$/, "")
    .replace(/^(claude-[a-z]+-\d+)-(\d+)$/, "$1.$2");
}

export function referencePricing(
  model: string,
  live?: ReadonlyMap<string, Rates | undefined>,
) {
  const slug = pricingSlug(model);

  return (
    live?.get(model) ??
    live?.get(slug) ??
    reference.get(slug.replace(/-(astra|sol|terra|luna)-pro$/, "-$1"))
  );
}

export function tokenCost(
  rates: Rates | undefined,
  tokens: { uncached: number; output: number; read: number; written: number },
  longContext = false,
) {
  if (!rates) return 0;

  const input =
    tokens.uncached * rates.input +
    tokens.read * (rates.cacheRead ?? rates.input) +
    tokens.written * (rates.cacheWrite ?? rates.input);

  return (
    input * (longContext ? 2 : 1) +
    tokens.output * rates.output * (longContext ? 1.5 : 1)
  );
}

export function amount(value: unknown) {
  const number =
    typeof value === "string" && value.trim() ? Number(value) : value;

  return typeof number === "number" && Number.isFinite(number) && number >= 0
    ? number
    : undefined;
}

function cost(value: unknown) {
  if (!value || typeof value !== "object") return undefined;

  if ("cost" in value) return amount(value.cost);

  if (
    "usage" in value &&
    value.usage &&
    typeof value.usage === "object" &&
    "cost" in value.usage
  )
    return amount(value.usage.cost);

  return undefined;
}

function gatewayMetadata(chunk: unknown) {
  if (!chunk || typeof chunk !== "object" || !("providerMetadata" in chunk))
    return undefined;

  const metadata = chunk.providerMetadata;

  if (!metadata || typeof metadata !== "object" || !("gateway" in metadata))
    return undefined;

  const usd = cost(metadata.gateway);

  return usd === undefined ? undefined : { gateway: { cost: usd } };
}

export const metadataExtractor = {
  extractMetadata: ({ parsedBody }: { parsedBody: unknown }) =>
    Promise.resolve(gatewayMetadata(parsedBody)),
  createStreamExtractor() {
    let metadata: ReturnType<typeof gatewayMetadata>;

    return {
      processChunk(chunk: unknown) {
        metadata = gatewayMetadata(chunk) ?? metadata;
      },
      buildMetadata: () => metadata,
    };
  },
};

function extendedWrites(usage: LanguageModelUsage) {
  const input = usage.raw?.["input_tokens_details"];

  const writes =
    input && typeof input === "object" && "cache_write_tokens_details" in input
      ? input["cache_write_tokens_details"]
      : undefined;

  return writes && typeof writes === "object" && "ttl_12h_tokens" in writes
    ? (amount(writes["ttl_12h_tokens"]) ?? 0)
    : 0;
}

export function stepUsage(
  usage: LanguageModelUsage,
  metadata: ProviderMetadata | undefined,
  rates: Rates | undefined,
  model: string,
) {
  const details = usage.inputTokenDetails;
  const read = amount(details.cacheReadTokens) ?? 0;
  const written = amount(details.cacheWriteTokens) ?? 0;

  const uncached =
    amount(details.noCacheTokens) ??
    Math.max(0, (amount(usage.inputTokens) ?? 0) - read - written);

  const inputTokens = amount(usage.inputTokens) ?? uncached + read + written;
  const outputTokens = amount(usage.outputTokens) ?? 0;

  const reported =
    cost(metadata?.["gateway"]) ??
    cost(metadata?.["vercel-gateway"]) ??
    cost(metadata?.["openrouter"]) ??
    cost(usage.raw);

  if (reported !== undefined)
    return { inputTokens, outputTokens, costUsd: reported };

  const longContext =
    inputTokens > 272_000 &&
    /^gpt-(?:5\.[45]|(?:5\.6|6(?:\.\d+)?)-(?:astra|sol|terra|luna))(?:-pro)?$/.test(
      pricingSlug(model),
    );

  const costUsd = tokenCost(
    rates ?? referencePricing(model),
    {
      uncached,
      read,
      written: written + (written ? extendedWrites(usage) : 0),
      output: outputTokens,
    },
    longContext,
  );

  return { inputTokens, outputTokens, costUsd: amount(costUsd) ?? 0 };
}
