import type { Bot } from "../types.ts";

export interface MentionMatch {
  start: number;
  end: number;
  query: string;
}

export function findMention(text: string, caret: number) {
  if (caret <= 0 || caret > text.length) return undefined;

  const start = text.lastIndexOf("@", caret - 1);

  if (start < 0 || (start > 0 && !/[\s([{",']/u.test(text.charAt(start - 1))))
    return undefined;

  const query = text.slice(start + 1, caret);

  return /^[a-zA-Z0-9._-]*$/u.test(query)
    ? ({ start, end: caret, query } satisfies MentionMatch)
    : undefined;
}

export function matchMentionBots(bots: readonly Bot[], query: string) {
  const term = query.toLowerCase();

  return bots
    .filter((bot) => bot.profile.name.toLowerCase().includes(term))
    .toSorted(
      (left, right) =>
        Number(right.profile.name.toLowerCase().startsWith(term)) -
          Number(left.profile.name.toLowerCase().startsWith(term)) ||
        Number(right.lead) - Number(left.lead) ||
        left.profile.name.localeCompare(right.profile.name),
    );
}

export function insertMention(text: string, match: MentionMatch, name: string) {
  const suffix = text.slice(match.end);
  const prefix = `${text.slice(0, match.start)}@${name}`;

  return {
    text: prefix + (/^\s/u.test(suffix) ? "" : " ") + suffix,
    caret: prefix.length + 1,
  };
}
