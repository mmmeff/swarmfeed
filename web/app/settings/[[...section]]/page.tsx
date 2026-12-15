import { notFound } from "next/navigation";
import { sections } from "@/settings/sections.ts";
import { LocalWorkspace } from "@/swarm/local-workspace.tsx";

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ section?: string[] }>;
}) {
  const { section = [] } = await params;

  const path = ["/settings", ...section].join("/");
  const route = Object.values(sections).find((item) => item.href === path);

  if (!route) notFound();

  return <LocalWorkspace section={route.id} />;
}
