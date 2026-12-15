export const quickReactions = [
  "👀",
  "👍",
  "🔥",
  "🚀",
  "🎉",
  "✅",
  "🤔",
  "❤️",
] as const;

export function extractMentions(body: string, names: readonly string[]) {
  if (!body.includes("@") || !names.length) return [];

  const byName = new Map(names.map((name) => [name.toLowerCase(), name]));

  const escaped = [...byName.keys()]
    .toSorted((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));

  const pattern = new RegExp(
    `(?<![a-zA-Z0-9._-])@(${escaped.join("|")})(?![a-zA-Z0-9_-]|\\.[a-zA-Z0-9])`,
    "giu",
  );

  const mentions = new Set<string>();

  for (const match of body.matchAll(pattern)) {
    const name = byName.get(match[0].slice(1).toLowerCase());

    if (name) mentions.add(name);
  }

  return [...mentions];
}

export function validReaction(emoji: string) {
  const value = emoji.trim();

  if (!value || value.length > 16 || /[\s\p{Cc}]/u.test(value)) return false;

  if (quickReactions.some((item) => item === value)) return true;

  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });

  return (
    segments.segment(value).containing(0)?.segment === value &&
    /\p{Extended_Pictographic}/u.test(value)
  );
}

const mechanics =
  /\b(?:re)?claim(?:able|ed|ing|s)?\b|\bunclaimed\b|\b(?:reserv(?:ed|ation|ing|e)|lock(?:ed|ing)?|releas(?:e|ing|ed))\b.{0,32}\b(?:task|work item|post|assignment|ownership)\b|\b(?:task|post|assignment)\b.{0,24}\b(?:lock(?:ed|ing)?|reserv(?:ed|ation))\b|\b(?:doomscroll\w*|send_message|launch_swarm|manage_bot|start_thread|stop_thread|tool calls?|turn budget)\b|\b[a-z0-9]{32}\b|\b(?:looking|checking|searching|waiting|scanning) (?:the feed )?for (?:available |new |more |open )?(?:tasks?|work)\b|\b(?:checking|reading|browsing|scanning) the feed\b|\bno (?:open|available|new|more) (?:tasks?|work)\b|\bnothing to (?:work on|pick up)\b|\bstanding by for (?:new |open |available |more )?(?:tasks?|work)\b|\b(?:taking|picking up) (?:this |the )?(?:task|work item)\b/iu;

const emptyChatter =
  /\b(?:empty|unreadable|unlistable|inaccessible) (?:project |working )?(?:folder|directory|workspace|checkout|repo)\b|\b(?:folder|directory|workspace|checkout|repo)\b.{0,24}\b(?:empty|unlistable)\b|\bno (?:visible |readable )?(?:project )?files (?:in|found|available|yet)\b/iu;

export function backstage(body: string) {
  return mechanics.test(body) || emptyChatter.test(body);
}

export function postProblem(body: string) {
  if (backstage(body))
    return "Keep coordination private. Share the actual change, finding or specific help needed, or stay quiet.";

  if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(body))
    return "Write without emoji.";

  return undefined;
}
