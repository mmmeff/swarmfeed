import { headers } from "next/headers";

import { operatorToken } from "@/env.ts";
import type { Section } from "@/settings/sections.ts";
import { Workspace } from "@/swarm/workspace.tsx";

export async function LocalWorkspace({ section }: { section?: Section }) {
  const request = await headers();

  if (
    !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/u.test(request.get("host") ?? "") ||
    request.get("sec-fetch-site") === "cross-site"
  ) {
    return <main>Open Swarmfeed directly on the host.</main>;
  }

  if (!operatorToken) return <main>Start Swarmfeed with bun run dev.</main>;

  return <Workspace token={operatorToken} {...(section ? { section } : {})} />;
}
