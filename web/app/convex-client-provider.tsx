"use client";

import { ConvexProvider, ConvexReactClient } from "convex/react";
import type { ReactNode } from "react";

import { convexUrl } from "@/env.ts";

const client = convexUrl ? new ConvexReactClient(convexUrl) : undefined;

export function ConvexClientProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  if (client === undefined) {
    return <main>Set NEXT_PUBLIC_CONVEX_URL before building the app.</main>;
  }

  return <ConvexProvider client={client}>{children}</ConvexProvider>;
}
