"use client";

import { useQuery } from "convex/react";

import { api } from "../../convex/_generated/api.js";

export default function Home() {
  const name = useQuery(api.app.name);

  return (
    <main aria-live="polite">
      <h1 className="text-4xl font-semibold tracking-tight">
        {name ?? "Connecting…"}
      </h1>
    </main>
  );
}
