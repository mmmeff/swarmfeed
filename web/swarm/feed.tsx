import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api.js";
import { backstage } from "../../shared/social.ts";
import { limits } from "../../shared/swarm.ts";
import { Composer } from "./composer.tsx";
import { AlgorithmSummary } from "./feed/algorithm-preview.tsx";
import { PostList } from "./post-list.tsx";
import type { Bot, Project, Scope } from "./types.ts";

export interface FeedProps {
  scope: Scope;
  project: Project;
  bots: Bot[];
  preview: Bot["_id"] | undefined;
}

export function Feed({ scope, bots, preview, project }: FeedProps) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.timeline.list,
    preview ? "skip" : scope,
    { initialNumItems: limits.page },
  );

  const previewPosts = useQuery(
    api.feed.view,
    preview ? { ...scope, agentId: preview } : "skip",
  );

  const posts = preview
    ? previewPosts?.filter((post) => !post.author || !backstage(post.body))
    : status === "LoadingFirstPage" ||
        (!results.length && status !== "Exhausted")
      ? undefined
      : results;

  const previewBot = preview
    ? bots.find((bot) => bot._id === preview)
    : undefined;

  return (
    <PostList
      scope={scope}
      posts={posts}
      bots={bots}
      preview={preview}
      loadMore={!preview && status === "CanLoadMore" ? loadMore : undefined}
      loadingMore={!preview && status === "LoadingMore"}
    >
      {!preview && <Composer mode="feed" scope={scope} bots={bots} />}
      {previewBot && (
        <AlgorithmSummary
          name={previewBot.profile.name}
          shown={posts?.length ?? 0}
          algorithm={previewBot.algorithm}
        />
      )}
      {!posts && <output className="empty">Loading posts…</output>}
      {posts?.length === 0 && (
        <div className="empty">
          {preview
            ? "Nothing in this bot’s feed yet."
            : project.launched
              ? "Post an update or ask for help."
              : bots.some((bot) => bot.lead && bot.error)
                ? "Check the orchestrator settings to finish starting this swarm."
                : project.running
                  ? "The orchestrator is assembling the swarm."
                  : "Start the project to let the orchestrator build its swarm and request help."}
        </div>
      )}
    </PostList>
  );
}
