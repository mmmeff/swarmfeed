"use server";

import { headers } from "next/headers";
import { command, result } from "../../shared/provider-commands.ts";
import type { Command } from "../../shared/provider-commands.ts";
import { operatorToken, providerUrl } from "@/env.ts";

export async function manageProvider(token: string, input: Command) {
  const request = await headers();

  const host = request.get("host");

  if (
    !operatorToken ||
    token !== operatorToken ||
    !providerUrl ||
    !host ||
    !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/u.test(host) ||
    request.get("origin") !== `http://${host}`
  )
    throw new Error("Local operator required.");

  const response = await fetch(providerUrl, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    headers: {
      authorization: `Bearer ${operatorToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(command.parse(input)),
  });

  return result.parse(await response.json());
}
