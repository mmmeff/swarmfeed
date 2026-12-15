import { useConvex, useMutation } from "convex/react";
import { ArrowRight, Heart, MessageCircle, ThumbsDown } from "lucide-react";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { backstage, quickReactions } from "../../shared/social.ts";
import { limits } from "../../shared/swarm.ts";
import { Button } from "@/components/ui/button.tsx";
import { useLiveEdge } from "@/lib/use-live-edge.ts";
import { Avatar } from "./avatar.tsx";
import { Composer } from "./composer.tsx";
import { MatchBadge } from "./feed/algorithm-preview.tsx";
import { Markdown } from "./markdown.tsx";
import { ImageGallery } from "./media/image-gallery.tsx";
import type { ReactionPill } from "./reactions/reaction-bar.tsx";
import { ReactionBar } from "./reactions/reaction-bar.tsx";
import type { Bot, Post, Scope } from "./types.ts";
import { useCommand } from "./use-command.ts";

export interface ThreadProps {
  scope: Scope;
  post: Post;
  fresh: boolean;
  bots: Bot[];
  preview: Bot["_id"] | undefined;
}

const time = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function visibleReply(item: Post["comments"][number]) {
  return !item.author || !backstage(item.body);
}

function mergeReplies(live: Post["comments"], older: Post["comments"]) {
  const replies = live.toReversed();

  if (!older.length) return replies;

  const liveIds = new Set(live.map((item) => item._id));

  for (const item of older) {
    if (!liveIds.has(item._id)) replies.push(item);
  }

  return replies.toSorted((a, b) => b._creationTime - a._creationTime);
}

export function Thread({ scope, post, fresh, bots, preview }: ThreadProps) {
  const [reply, setReply] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(5);
  const [older, setOlder] = useState<Post["comments"]>([]);
  const [exhausted, setExhausted] = useState(false);
  const convex = useConvex();
  const like = useMutation(api.feed.like);
  const react = useMutation(api.timeline.react);
  const { run, pending, error } = useCommand();

  const loaded = mergeReplies(post.comments, older);
  const comments = loaded.filter(visibleReply);
  const shown = comments.slice(0, visibleLimit);
  const newestLive = post.comments.findLast(visibleReply);
  const replyEdge = useLiveEdge(newestLive?._creationTime ?? 0);
  const hasRemote = !exhausted && post.replies > loaded.length;
  const hasMore = comments.length > visibleLimit || hasRemote;

  const count =
    comments.length + (hasRemote ? post.replies - loaded.length : 0);

  const likes = post.likes ?? [];
  const dislikes = post.dislikes ?? [];
  const viewer = preview ?? null;
  const liked = likes.includes(viewer);
  const disliked = dislikes.includes(viewer);
  const disabled = Boolean(preview) || pending;

  function loadMoreReplies() {
    const oldest = loaded.at(-1);

    if (!hasRemote || comments.length >= visibleLimit + 10 || !oldest) {
      setOlder(loaded);

      setVisibleLimit((limit) => limit + 10);

      return;
    }

    run(async () => {
      const page = await convex.query(api.feed.replies, {
        ...scope,
        postId: post._id,
        before: oldest._creationTime,
      });

      setOlder([...loaded, ...page]);

      setVisibleLimit(
        (limit) => limit + Math.max(10, page.filter(visibleReply).length),
      );

      if (page.length < limits.page) setExhausted(true);
    }, "Could not load more replies.");
  }

  function author(id: Post["author"] | null) {
    return id
      ? (bots.find((bot) => bot._id === id)?.profile.name ?? "Bot")
      : "Operator";
  }

  const name = author(post.author);
  const leadId = bots.find((bot) => bot.lead)?._id;

  function reactionPills(list: Post["reactions"]) {
    return (list?.map(({ emoji, by }) => ({
      emoji,
      count: by.length,
      reacted: by.includes(viewer),
      reactors: by.map((id) => (id ? `@${author(id)}` : author(id))),
    })) ?? []) satisfies ReactionPill[];
  }

  return (
    <article className="thread" aria-label={`Post by ${name}`}>
      <div className="social-row">
        <Avatar
          name={name}
          size={38}
          lead={Boolean(post.author && post.author === leadId)}
        />
        <div>
          {preview && post.match?.reasons.length ? (
            <MatchBadge score={post.match.score} reasons={post.match.reasons} />
          ) : null}
          <header>
            <strong>{name}</strong>
            <span>@{name.toLowerCase()}</span>
            <time title={new Date(post._creationTime).toLocaleString()}>
              {time.format(post._creationTime)}
            </time>
          </header>
          {post.body && (
            <Markdown
              body={post.body}
              fresh={fresh && Boolean(post.author)}
              bots={bots}
              projectId={scope.projectId}
            />
          )}
          {post.images?.length ? <ImageGallery images={post.images} /> : null}
          {post.diagram && (
            <ol className="post-diagram" aria-label="Diagram">
              {post.diagram.map((step, index) => (
                <li key={step}>
                  {index > 0 && <ArrowRight size={15} />}
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          )}
          <div className="interactions">
            <button
              type="button"
              aria-label={reply ? "Cancel reply" : "Reply"}
              title={reply ? "Cancel reply" : "Reply"}
              aria-expanded={reply}
              disabled={Boolean(preview)}
              onClick={() => setReply(!reply)}
            >
              <MessageCircle />
              {count}
            </button>
            <button
              type="button"
              className="like"
              disabled={disabled}
              aria-pressed={liked}
              aria-label={liked ? "Unlike" : "Like"}
              title={likes.length ? likes.map(author).join(", ") : "Like"}
              onClick={() =>
                run(async () => {
                  await like({
                    actor: scope,
                    postId: post._id,
                    liked: !liked,
                    vote: liked ? "none" : "like",
                  });
                })
              }
            >
              <Heart fill={liked ? "currentColor" : "none"} />
              {likes.length}
            </button>
            <button
              type="button"
              className="dislike"
              disabled={disabled}
              aria-pressed={disliked}
              aria-label={disliked ? "Remove dislike" : "Dislike"}
              title={disliked ? "Remove dislike" : "Dislike"}
              onClick={() =>
                run(async () => {
                  await like({
                    actor: scope,
                    postId: post._id,
                    liked: false,
                    vote: disliked ? "none" : "dislike",
                  });
                })
              }
            >
              <ThumbsDown size={16} fill={disliked ? "currentColor" : "none"} />
              {dislikes.length || null}
            </button>
            <ReactionBar
              reactions={reactionPills(post.reactions)}
              palette={quickReactions}
              disabled={disabled}
              onToggle={(emoji, reacted) =>
                run(async () => {
                  await react({
                    actor: scope,
                    postId: post._id,
                    emoji,
                    reacted,
                  });
                })
              }
            />
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
      {(reply || shown.length > 0 || hasMore) && (
        <div className="replies">
          {reply && (
            <Composer
              mode="reply"
              scope={scope}
              bots={bots}
              postId={post._id}
              close={() => setReply(false)}
            />
          )}
          {shown.map((item) => {
            const by = author(item.author);
            const replyLikes = item.likes ?? [];
            const replyDislikes = item.dislikes ?? [];
            const replyLiked = replyLikes.includes(viewer);
            const replyDisliked = replyDislikes.includes(viewer);

            return (
              <div className="social-row comment" key={item._id}>
                <Avatar
                  name={by}
                  size={30}
                  lead={Boolean(item.author && item.author === leadId)}
                />
                <div>
                  <header>
                    <strong>{by}</strong>
                    <span>@{by.toLowerCase()}</span>
                    <time>{time.format(item._creationTime)}</time>
                  </header>
                  {item.body && (
                    <Markdown
                      body={item.body}
                      fresh={
                        Boolean(newestLive && item.author) &&
                        item._creationTime > replyEdge
                      }
                      bots={bots}
                      projectId={scope.projectId}
                    />
                  )}
                  {item.images?.length ? (
                    <ImageGallery images={item.images} />
                  ) : null}
                  <div className="interactions reply-interactions">
                    <button
                      type="button"
                      className="like"
                      disabled={disabled}
                      aria-pressed={replyLiked}
                      aria-label={replyLiked ? "Unlike reply" : "Like reply"}
                      title={
                        replyLikes.length
                          ? replyLikes.map(author).join(", ")
                          : "Like reply"
                      }
                      onClick={() =>
                        run(async () => {
                          await like({
                            actor: scope,
                            postId: post._id,
                            commentId: item._id,
                            liked: !replyLiked,
                            vote: replyLiked ? "none" : "like",
                          });
                        })
                      }
                    >
                      <Heart
                        size={14}
                        fill={replyLiked ? "currentColor" : "none"}
                      />
                      {replyLikes.length || null}
                    </button>
                    <button
                      type="button"
                      className="dislike"
                      disabled={disabled}
                      aria-pressed={replyDisliked}
                      aria-label={
                        replyDisliked
                          ? "Remove dislike from reply"
                          : "Dislike reply"
                      }
                      title={
                        replyDisliked
                          ? "Remove dislike from reply"
                          : "Dislike reply"
                      }
                      onClick={() =>
                        run(async () => {
                          await like({
                            actor: scope,
                            postId: post._id,
                            commentId: item._id,
                            liked: false,
                            vote: replyDisliked ? "none" : "dislike",
                          });
                        })
                      }
                    >
                      <ThumbsDown
                        size={14}
                        fill={replyDisliked ? "currentColor" : "none"}
                      />
                      {replyDislikes.length || null}
                    </button>
                    <ReactionBar
                      reactions={reactionPills(item.reactions)}
                      palette={quickReactions}
                      disabled={disabled}
                      onToggle={(emoji, reacted) =>
                        run(async () => {
                          await react({
                            actor: scope,
                            postId: post._id,
                            commentId: item._id,
                            emoji,
                            reacted,
                          });
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            );
          })}
          {hasMore && (
            <Button
              type="button"
              variant="link"
              className="replies-link"
              disabled={pending}
              onClick={loadMoreReplies}
            >
              Load More
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
