import { useQuery } from "convex/react";
import { Pencil } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "../../convex/_generated/api.js";
import { Button } from "@/components/ui/button.tsx";
import { ChunkText } from "@/components/ui/chunk-text.tsx";
import { CreateButton } from "@/components/ui/create-button.tsx";
import { Avatar } from "./avatar.tsx";
import type { Scope } from "./types.ts";

export interface RosterProps {
  scope: Scope;
  configured: boolean;
  onNavigate: () => void;
}

export function Roster({ scope, configured, onNavigate }: RosterProps) {
  const bots = useQuery(api.projects.members, scope);
  const router = useRouter();
  const params = useSearchParams();
  const lead = bots?.find((bot) => bot.lead);
  const active = params.get("agent");

  const members =
    lead && bots?.[0] !== lead
      ? bots?.toSorted((a, b) => Number(b.lead) - Number(a.lead))
      : bots;

  function open(query: string) {
    router.push(`/?project=${scope.projectId}&${query}`, { scroll: false });

    onNavigate();
  }

  return (
    <section className="roster" aria-label="Swarm">
      <div className="row">
        <h2>Swarm {bots && <span>{bots.length}</span>}</h2>
      </div>
      {members?.map((bot) => {
        const working = bot.status === "running" || bot.inbox === "running";
        const waiting = bot.status === "queued" || bot.inbox === "queued";

        const status = !bot.profile.enabled
          ? "Disabled"
          : working
            ? "Working"
            : waiting
              ? "Queued"
              : bot.error || bot.chatError
                ? "Stopped"
                : "Idle";

        const { name } = bot.profile;

        return (
          <div
            className="member"
            key={bot._id}
            data-lead={bot.lead}
            data-active={active === bot._id}
            data-status={status}
          >
            <button
              className="person"
              type="button"
              aria-label={`Open ${name} stream`}
              onClick={() => open(`agent=${bot._id}`)}
            >
              <span className="bot-face">
                <Avatar name={name} size={bot.lead ? 32 : 24} lead={bot.lead} />
                <span className="presence" title={status} />
              </span>
              <span className="bot-text">
                <strong>@{name}</strong>
                <small>
                  <ChunkText text={status === "Idle" ? "Idle" : bot.activity} />
                </small>
              </span>
            </button>
            <div className="member-actions">
              <Button
                variant="ghost"
                size="icon"
                title="Edit bot"
                aria-label={`Edit ${name}`}
                onClick={() => open(`agent=${bot._id}&edit=${bot._id}`)}
              >
                <Pencil />
              </Button>
            </div>
          </div>
        );
      })}
      {configured && (
        <div className="roster-add">
          <CreateButton label="New bot" onClick={() => open("edit=new")} />
        </div>
      )}
    </section>
  );
}
