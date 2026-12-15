import { useQuery } from "convex/react";
import { Collapsible } from "radix-ui";
import { useState } from "react";
import { api } from "../../../convex/_generated/api.js";
import { Avatar } from "../avatar.tsx";
import type { Bot, Project, WorkspaceData } from "../types.ts";

export interface SpendReadoutProps {
  token: string;
  project: Project;
  catalog: WorkspaceData["catalog"];
}

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

const tokens = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 3,
});

const share = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});

function cost(usd: number) {
  if (usd > 0 && usd < 0.01)
    return usd < 0.0001 ? "<$0.0001" : `$${usd.toFixed(4)}`;

  return dollars.format(usd);
}

function usage({
  inputTokens,
  outputTokens,
  turns,
}: NonNullable<Bot["spend"]>) {
  const input = tokens.format(inputTokens).replace("K", "k");
  const output = tokens.format(outputTokens).replace("K", "k");

  return `${input} in · ${output} out · ${turns} ${turns === 1 ? "turn" : "turns"}`;
}

export function SpendReadout({ token, project, catalog }: SpendReadoutProps) {
  const [panel, setPanel] = useState<"closed" | "hover" | "focus" | "pinned">(
    "closed",
  );

  const open = panel !== "closed";

  const bots = useQuery(api.projects.members, {
    token,
    projectId: project._id,
  });

  if (!bots) return null;

  const total = { costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 0 };
  let unpriced = false;

  for (const { spend } of bots) {
    if (!spend) continue;

    total.costUsd += spend.costUsd;
    total.inputTokens += spend.inputTokens;
    total.outputTokens += spend.outputTokens;
    total.turns += spend.turns;

    if (spend.turns > 0 && spend.costUsd === 0) unpriced = true;
  }

  const amount = cost(total.costUsd);

  const ranked = bots.toSorted(
    (a, b) =>
      (b.spend?.costUsd ?? 0) - (a.spend?.costUsd ?? 0) ||
      (b.spend?.turns ?? 0) - (a.spend?.turns ?? 0) ||
      Number(b.lead) - Number(a.lead),
  );

  function dismissPreview(event: KeyboardEvent) {
    if (event.key === "Escape") setPanel("closed");
  }

  return (
    <Collapsible.Root
      className="spend-readout"
      open={open}
      onOpenChange={() => setPanel(panel === "pinned" ? "closed" : "pinned")}
      data-open={open}
      ref={(node) => {
        if (!node || panel !== "hover") return undefined;

        document.addEventListener("keydown", dismissPreview);

        return () => document.removeEventListener("keydown", dismissPreview);
      }}
      onPointerEnter={(event) => {
        if (!open && event.pointerType !== "touch") setPanel("hover");
      }}
      onPointerLeave={() => {
        if (panel === "hover") setPanel("closed");
      }}
      onFocus={() => {
        if (panel !== "pinned") setPanel("focus");
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPanel("closed");
      }}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;

        event.preventDefault();

        event.currentTarget.querySelector("button")?.focus();

        setPanel("closed");
      }}
    >
      <Collapsible.Trigger
        className="spend-trigger"
        aria-label={`Swarm spend: ${amount}`}
        aria-expanded={open}
        onClick={(event) => event.currentTarget.focus()}
      >
        Swarm <strong>{amount}</strong>
      </Collapsible.Trigger>
      <Collapsible.Content forceMount asChild tabIndex={0} inert={!open}>
        <section className="spend-panel" aria-label="Swarm spend by agent">
          <header>
            <h2>
              <span>{project.name}</span> swarm spend
            </h2>
            <strong>{amount}</strong>
            <small>{usage(total)}</small>
          </header>
          <ul className="spend-agents">
            {ranked.map(({ _id, profile, lead, spend }) => {
              const model =
                profile.model ??
                catalog.harness?.[lead ? "orchestrator" : "agent"].model;

              const label =
                catalog.models.find((item) => item.id === model)?.label ??
                model;

              const usd = spend?.costUsd ?? 0;
              const fraction = total.costUsd > 0 ? usd / total.costUsd : 0;

              return (
                <li key={_id}>
                  <Avatar name={profile.name} size={22} lead={lead} />
                  <div className="spend-identity">
                    <strong>@{profile.name}</strong>
                    <small title={model}>
                      {label ?? "No model configured"}
                    </small>
                  </div>
                  <div className="spend-cost">
                    <strong>{cost(usd)}</strong>
                    {total.costUsd > 0 && (
                      <small>{share.format(fraction)}</small>
                    )}
                  </div>
                  <div className="spend-bar" aria-hidden="true">
                    <div style={{ width: `${fraction * 100}%` }} />
                  </div>
                  <small>{spend?.turns ? usage(spend) : "No spend yet"}</small>
                </li>
              );
            })}
          </ul>
          {unpriced && (
            <small>Unpriced endpoints report tokens at $0.00.</small>
          )}
        </section>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
