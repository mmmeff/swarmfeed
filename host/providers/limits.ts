import { APICallError, StreamProviderError } from "ai";
import type { ConvexClient } from "convex/browser";
import { api } from "../../convex/_generated/api.js";

export class UsageLimit extends Error {
  readonly until: number;

  constructor(until: number) {
    super("Subscription usage limit reached.");

    this.until = until;
  }
}

function exhausted(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    value.code === "subscription_sharing_usage_limit_exceeded"
  );
}

function exhaustedResponse(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    exhausted(value.error)
  );
}

export function codexLimit(error: unknown) {
  if (exhausted(error)) return true;

  const data: unknown =
    APICallError.isInstance(error) || StreamProviderError.isInstance(error)
      ? error.data
      : error;

  return (
    exhausted(data) ||
    exhaustedResponse(data) ||
    (typeof data === "object" &&
      data !== null &&
      "response" in data &&
      exhaustedResponse(data.response))
  );
}

export async function rotate<T>(
  client: ConvexClient,
  token: string,
  accounts: string[],
  execute: (id: string) => Promise<T>,
) {
  const attempt: (index: number) => Promise<T> = async (index) => {
    const id = accounts[index];

    if (!id) throw new UsageLimit(0);

    try {
      return await execute(id);
    } catch (error) {
      if (!(error instanceof UsageLimit) && !codexLimit(error)) throw error;

      const limit = error instanceof UsageLimit ? error : new UsageLimit(0);

      process.stderr.write(
        JSON.stringify({ event: "subscription.limited", id }) + "\n",
      );

      await client.mutation(api.providers.update, {
        token,
        id,
        change: { kind: "limited", until: limit.until },
      });

      if (index + 1 === accounts.length) throw limit;

      return attempt(index + 1);
    }
  };

  return attempt(0);
}
