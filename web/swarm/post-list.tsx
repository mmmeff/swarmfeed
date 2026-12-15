import { useCallback, useRef, useState } from "react";
import type { ReactNode } from "react";
import { limits } from "../../shared/swarm.ts";
import {
  alignRange,
  initialRange,
  space,
  virtualWindow,
} from "@/lib/virtual-window.ts";
import { Thread } from "./thread.tsx";
import type { Bot, Post, Scope } from "./types.ts";

export interface PostListProps {
  posts: Post[] | undefined;
  scope: Scope;
  bots: Bot[];
  preview: Bot["_id"] | undefined;
  loadMore: ((count: number) => void) | undefined;
  loadingMore: boolean;
  children: ReactNode;
}

const preload = 480;

export function PostList({
  posts,
  scope,
  bots,
  preview,
  loadMore,
  loadingMore,
  children,
}: PostListProps) {
  const [heights] = useState(() => new Map<string, number>());
  const [nodes] = useState(() => new Map<string, HTMLDivElement>());
  const resize = useRef<ResizeObserver | null>(null);
  const refresh = useRef<(() => void) | null>(null);
  const before = useRef<HTMLDivElement>(null);
  const after = useRef<HTMLDivElement>(null);

  const visible = useRef<{
    id: string;
    index: number;
    start: number;
    top: number;
  } | null>(null);

  const [range, setRange] = useState(initialRange);
  const aligned = alignRange(posts, range);
  const { start, end, anchor } = aligned;

  if (aligned !== range) setRange(aligned);

  const latest = preview
    ? posts?.reduce((time, post) => Math.max(time, post._creationTime), 0)
    : posts && (posts[0]?._creationTime ?? 0);

  const [initial, setInitial] = useState(latest);

  const hidden = start ? latest : posts?.[end]?._creationTime;

  if (initial === undefined && latest !== undefined) setInitial(latest);

  if (initial !== undefined && hidden !== undefined && hidden > initial)
    setInitial(hidden);

  const observePost = useCallback(
    (node: HTMLDivElement | null) => {
      const id = node?.getAttribute("data-post-id");

      if (!node || !id) return undefined;

      nodes.set(id, node);

      resize.current?.observe(node);

      return () => {
        resize.current?.unobserve(node);

        nodes.delete(id);
      };
    },
    [nodes],
  );

  const observe = useCallback(
    (root: HTMLDivElement | null) => {
      if (!root) return undefined;

      const observer = new ResizeObserver((entries) => {
        if (!root.clientHeight || !root.offsetParent) return;

        for (const { target, contentRect } of entries) {
          const id = target.getAttribute("data-post-id");

          if (id && contentRect.height > 0) heights.set(id, contentRect.height);
        }

        refresh.current?.();
      });

      resize.current = observer;

      observer.observe(root);

      const composer = root.querySelector(":scope > .composer");

      if (composer) observer.observe(composer);

      for (const node of nodes.values()) observer.observe(node);

      return () => {
        observer.disconnect();

        resize.current = null;
      };
    },
    [heights, nodes],
  );

  const observeBottom = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) refresh.current?.();
      },
      { root: node.parentElement, rootMargin: `${preload}px 0px` },
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  function commit(list: HTMLDivElement | null) {
    const root = list?.parentElement;

    if (!list || !root || !before.current || !after.current) return;

    if (!posts?.length) {
      heights.clear();

      visible.current = null;
    }

    const top = posts ? space(posts, heights, 0, start) : 0;
    const bottom = posts ? space(posts, heights, end, posts.length) : 0;

    before.current.style.height = `${top}px`;

    after.current.style.height = `${bottom}px`;

    const restore = () => {
      const previous = visible.current;

      if (
        !anchor ||
        previous?.id !== anchor.id ||
        (previous.index === anchor.index && previous.start === start)
      )
        return;

      const node = nodes.get(anchor.id);

      if (!node || !root.clientHeight || !root.offsetParent) return;

      root.scrollTop = node.offsetTop - previous.top;

      previous.index = anchor.index;

      previous.start = start;
    };

    restore();

    refresh.current = () => {
      const viewport = root.clientHeight;

      if (!viewport || !root.offsetParent) return;

      restore();

      if (posts?.length) {
        const next = virtualWindow(
          posts,
          heights,
          start,
          top,
          root.scrollTop - list.offsetTop,
          viewport,
        );

        const node = next.anchor && nodes.get(next.anchor.id);

        visible.current =
          next.anchor && node
            ? { ...next.anchor, start, top: node.offsetTop - root.scrollTop }
            : null;

        if (
          next.start !== start ||
          next.end !== end ||
          next.anchor?.id !== anchor?.id
        )
          setRange(next);
      }

      if (loadMore && root.scrollHeight - root.scrollTop - viewport < preload)
        loadMore(limits.page);
    };
  }

  return (
    <div
      className="feed-scroll"
      ref={observe}
      onScroll={() => refresh.current?.()}
    >
      {children}
      <div ref={commit}>
        <div className="feed-spacer" ref={before} aria-hidden="true" />
        {posts?.slice(start, end).map((post) => {
          const fresh =
            start === 0 &&
            initial !== undefined &&
            post._creationTime > initial;

          return (
            <div
              className="post-slot"
              data-new={fresh}
              key={post._id}
              data-post-id={post._id}
              ref={observePost}
            >
              <div>
                <Thread
                  scope={scope}
                  bots={bots}
                  preview={preview}
                  post={post}
                  fresh={fresh}
                />
              </div>
            </div>
          );
        })}
        <div className="feed-spacer" ref={after} aria-hidden="true" />
      </div>
      {loadMore && (
        <div className="feed-sentinel" aria-hidden="true" ref={observeBottom} />
      )}
      {loadingMore && (
        <output className="feed-loading">Loading older posts…</output>
      )}
    </div>
  );
}
