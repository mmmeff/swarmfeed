import Link from "next/link";
import { Avatar } from "../avatar.tsx";
import type { Bot, Project } from "../types.ts";

export interface MentionPillProps {
  bot: Bot;
  projectId?: Project["_id"] | undefined;
}

export function MentionPill({ bot, projectId }: MentionPillProps) {
  const content = (
    <>
      <Avatar name={bot.profile.name} size={15} lead={bot.lead} />
      <span>@{bot.profile.name}</span>
    </>
  );

  return projectId ? (
    <Link
      className="mention-pill"
      href={`/?project=${projectId}&agent=${bot._id}`}
    >
      {content}
    </Link>
  ) : (
    <span className="mention-pill">{content}</span>
  );
}
