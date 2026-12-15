import type { Post } from "@/swarm/types.ts";

type Heights = ReadonlyMap<string, number>;

interface Range {
  start: number;
  end: number;
  anchor?: { id: Post["_id"]; index: number };
}

const overscan = 600;
const estimate = 150;

export const initialRange: Range = {
  start: 0,
  end: Math.ceil((900 + overscan) / estimate),
};

export function alignRange(posts: Post[] | undefined, range: Range) {
  if (!posts?.length) return initialRange;

  const { anchor, start, end } = range;

  if (!anchor || posts[anchor.index]?._id === anchor.id) return range;

  const index = posts.findIndex((post) => post._id === anchor.id);

  if (index < 0) return initialRange;

  const shift = index - anchor.index;

  return {
    start: Math.max(0, start + shift),
    end: Math.min(posts.length, end + shift),
    anchor: { id: anchor.id, index },
  };
}

function height(post: Post, heights: Heights) {
  return heights.get(post._id) ?? (post.diagram ? 260 : estimate);
}

export function space(
  posts: Post[],
  heights: Heights,
  from: number,
  to: number,
) {
  let total = 0;

  for (let index = from; index < to; index++) {
    const post = posts[index];

    if (post) total += height(post, heights);
  }

  return total;
}

export function virtualWindow(
  posts: Post[],
  heights: Heights,
  start: number,
  offset: number,
  top: number,
  viewport: number,
) {
  const lower = top - overscan;
  const upper = top + viewport + overscan;

  while (start > 0 && offset > lower) {
    const previous = posts[start - 1];

    if (previous) offset -= height(previous, heights);

    start--;
  }

  let end = start;
  let anchor: Range["anchor"];

  while (offset < upper) {
    const post = posts[end];

    if (!post) break;

    offset += height(post, heights);

    if (!anchor && top > 32 && offset > top)
      anchor = { id: post._id, index: end };

    end++;

    if (offset <= lower) start = end;
  }

  return anchor ? { start, end, anchor } : { start, end };
}
