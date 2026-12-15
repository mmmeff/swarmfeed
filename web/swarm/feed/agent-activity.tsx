import { CornerDownRight, Heart, PenLine, ThumbsDown } from "lucide-react";

export type FeedActionKind = "post" | "reply" | "react" | "like" | "dislike";

export interface FeedActionItem {
  _id: string;
  _creationTime: number;
  kind: FeedActionKind;
  postId: string;
  commentId?: string;
  targetAuthorName?: string;
  emoji?: string;
  body: string;
  targetExcerpt?: string;
  hasImages?: boolean;
  hasDiagram?: boolean;
}

export interface AgentFeedActivityProps {
  name: string;
  items: readonly FeedActionItem[] | undefined;
}

const timestamp = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const actionIcons = {
  post: <PenLine size={11} aria-hidden="true" />,
  reply: <CornerDownRight size={11} aria-hidden="true" />,
  like: <Heart size={11} aria-hidden="true" />,
  dislike: <ThumbsDown size={11} aria-hidden="true" />,
};

function actionLabel({ kind, targetAuthorName, commentId }: FeedActionItem) {
  if (kind === "post") return "Posted";

  const target = targetAuthorName ? `@${targetAuthorName}` : "Operator";

  if (kind === "reply") return `Replied to ${target}`;

  if (kind === "react") return `Reacted to ${target}`;

  return `${kind === "like" ? "Liked" : "Disliked"} ${target}’s ${commentId ? "reply" : "post"}`;
}

export function AgentFeedActivity({ name, items }: AgentFeedActivityProps) {
  if (items === undefined)
    return <output className="empty">Loading feed activity…</output>;

  if (items.length === 0)
    return <div className="empty">No feed actions from @{name} yet.</div>;

  return (
    <ol className="feed-ledger">
      {items.map((item) => {
        const { kind } = item;
        const date = new Date(item._creationTime);

        const excerpt =
          kind === "post" ? undefined : item.targetExcerpt?.trim();

        return (
          <li className="ledger-row" data-kind={kind} key={item._id}>
            <span className="ledger-node">
              {kind === "react" ? item.emoji : actionIcons[kind]}
            </span>
            <div className="ledger-entry">
              <div className="ledger-meta">
                <strong>{actionLabel(item)}</strong>
                <time dateTime={date.toISOString()}>
                  {timestamp.format(date)}
                </time>
              </div>
              {(kind === "post" || kind === "reply") && (
                <>
                  {item.body && <p className="ledger-body">{item.body}</p>}
                  {(item.hasImages || item.hasDiagram) && (
                    <div className="ledger-media">
                      {item.hasImages && <span>Image</span>}
                      {item.hasDiagram && <span>Diagram</span>}
                    </div>
                  )}
                </>
              )}
              {excerpt && (
                <blockquote className="ledger-quote">{excerpt}</blockquote>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
