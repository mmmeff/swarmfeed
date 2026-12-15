import { v } from "convex/values";
import type { GenericId, Infer } from "convex/values";

const servedPost = v.object({
  postId: v.id("posts"),
  terms: v.array(v.string()),
  author: v.string(),
});

export const interestProfile = v.object({
  terms: v.array(v.object({ key: v.string(), weight: v.number() })),
  authors: v.array(v.object({ id: v.string(), weight: v.number() })),
  threads: v.array(
    v.object({ postId: v.id("posts"), weight: v.number(), at: v.number() }),
  ),
  served: v.optional(v.array(servedPost)),
  engaged: v.number(),
  skipped: v.number(),
  threshold: v.number(),
  updated: v.number(),
});

export const algorithmSummary = v.object({
  topTerms: v.array(v.string()),
  mutedTerms: v.array(v.string()),
  engaged: v.number(),
  skipped: v.number(),
  threshold: v.number(),
});

type Interest = Infer<typeof interestProfile>;

type PostId = GenericId<"posts">;

type Content = {
  _id: PostId;
  body: string;
  author?: string;
  diagram?: string[];
};

type Candidate = Content & {
  owner?: string;
  pendingMentions?: string[];
  leadMentions?: string[];
  bestFit?: string;
  seenBy: string[];
  activity: number;
  state: string;
  likes?: readonly unknown[];
  dislikes?: readonly unknown[];
  images?: readonly unknown[];
};

type Member = {
  _id: string;
  profile: { name: string; persona: string; skills?: string[] | null };
  lead: boolean;
  task?: PostId;
  interest?: Interest;
};

const filler = new Set(
  `the that with from this have just been also some more into make done work working code file files change changes update updates post posts project swarm check checked checking using used need needs should would could there their about still after before really pretty look looks looking here what when where which they them then than will cant dont does didnt good nice quick small thing things issue task step part next ready going found fixed added running someone everyone anyone please your youre were these those only while want doing already much other another help through over under again around same most like better getting trying both first very able sure being because either well until right team worker agent engineer handle share focus responsible everything anything improve improving going built finished start started following implement implementation support`.split(
    " ",
  ),
);

const short = new Set(
  `ui ux qa ci cd db io os 3d 2d ai ml hud sfx css dom svg api sql cli fps gpu cpu mcp git ssh tls dns rgb png gif pdf csv url jwt orm ssr rsc dsp web app ios bug log map key`.split(
    " ",
  ),
);

function normalize(token: string) {
  if (token === "physic") return "physics";

  if (token.length < 5 || /(?:ss|us|is|ics|ous|ness|docs)$/u.test(token))
    return token;

  if (token.endsWith("ies")) return `${token.slice(0, -3)}y`;

  if (/(?:sses|(?<!ca)ches|shes|xes|zes)$/u.test(token))
    return token.slice(0, -2);

  if (token.endsWith("s")) return token.slice(0, -1);

  const stem = token.replace(/(?<=.{4})(?:ing|ed)$/u, "");

  if (stem === token) return token;

  if (/(?:cach|migrat|styl|compil|writ|rout|tun|creat|updat)$/u.test(stem))
    return `${stem}e`;

  return stem.replace(/([bdgmnprt])\1$/u, "$1");
}

export function extractTerms(text: string) {
  const terms = new Set<string>();

  const words = text
    .replace(/['’]/gu, "")
    .replace(/([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])/gu, "$1$3 $2$4")
    .toLowerCase();

  for (const match of words.matchAll(/[a-z0-9]+/gu)) {
    const token = match[0];

    if (
      token.length > 48 ||
      filler.has(token) ||
      (token.length < 4 && !short.has(token)) ||
      /^\d+$/u.test(token)
    )
      continue;

    const key = normalize(token);

    if (!filler.has(key)) terms.add(key);
  }

  for (const [path] of text.matchAll(/(?:[\w-]{1,48}\/){1,8}[\w.-]+/gu)) {
    const directory = path.slice(0, path.lastIndexOf("/"));

    if (directory.includes("/")) terms.add(`path:${directory.toLowerCase()}`);
  }

  return [...terms];
}

function postTerms(post: Content, reply?: string) {
  return extractTerms([post.body, ...(post.diagram ?? []), reply].join(" "));
}

const suggestion =
  /\?|\b(?:suggest(?:ion|ing|s)?|idea|should we|could we|what if|propose|recommend|need|stuck|blocked|blocker|missing)\b/iu;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function decay(interest: Interest | undefined, now: number) {
  return interest
    ? 0.5 ** (Math.max(0, now - interest.updated) / (45 * 60_000))
    : 1;
}

export function scorePost(posts: Iterable<Content>, now: number) {
  const documents = new Map<PostId, string[]>();
  const counts = new Map<string, number>();

  for (const post of posts) {
    const terms = postTerms(post);

    documents.set(post._id, terms);

    for (const key of terms) counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  for (const [key, frequency] of counts)
    counts.set(key, 1 + Math.log((documents.size + 1) / (frequency + 1)));

  const idf = (key: string) => counts.get(key) ?? 1;

  for (const terms of documents.values()) terms.sort((a, b) => idf(b) - idf(a));

  return (agent: Member, active?: Content | null) => {
    const { profile, interest, _id: id } = agent;

    const responsibilities = new Set(
      extractTerms(`${profile.persona} ${profile.name}`),
    );

    const skills = new Set(extractTerms(profile.skills?.join(" ") ?? ""));

    const task = new Set(
      active && (documents.get(active._id) ?? postTerms(active)),
    );

    const factor = decay(interest, now);

    const learned = new Map(
      interest?.terms.map(({ key, weight }) => [key, weight * factor]),
    );

    const authors = new Map(
      interest?.authors.map(({ id: author, weight }) => [
        author,
        weight * factor,
      ]),
    );

    return (post: Candidate, authorName?: string) => {
      const unseen = !post.seenBy.includes(id);
      const pending = post.pendingMentions?.includes(id);
      const tagged = post.leadMentions?.includes(id);

      const current =
        post._id === agent.task ||
        (post.owner === id && post.state === "claimed");

      const participating =
        unseen &&
        (post.author === id ||
          post.owner === id ||
          interest?.threads.some(
            ({ postId, weight }) =>
              postId === post._id && weight * factor >= 0.04,
          ));

      const open = post.state === "open";
      const fallback = open && post.bestFit === id;

      const mandatory =
        pending || tagged || current || participating || fallback;

      const terms = documents.get(post._id) ?? postTerms(post);
      const persona: string[] = [];
      const ongoing: string[] = [];
      const related: string[] = [];
      let personaScore = 0;
      let taskScore = 0;
      let learnedScore = 0;

      for (const key of terms) {
        const weight = idf(key);

        if (responsibilities.has(key) || skills.has(key)) {
          personaScore += (responsibilities.has(key) ? 0.4 : 0.24) * weight;

          persona.push(key);
        }

        if (task.has(key)) {
          taskScore += 0.42 * weight;

          ongoing.push(key);
        }

        const affinity = learned.get(key) ?? 0;

        learnedScore += 0.72 * weight * affinity;

        if (affinity > 0) related.push(key);
      }

      const domainMatch =
        Math.min(0.68, personaScore) + Math.min(0.75, taskScore) + learnedScore;

      const authorScore = clamp(
        authors.get(post.author ?? "operator") ?? 0,
        -0.35,
        0.45,
      );

      const asks = suggestion.test(post.body);

      const netLikes = (post.likes?.length ?? 0) - (post.dislikes?.length ?? 0);

      const bonus = clamp(
        (open ? 0.06 : 0) +
          (asks ? 0.04 : 0) +
          (post.images?.length || post.diagram?.length ? 0.03 : 0) +
          netLikes * 0.01,
        -0.12,
        0.12,
      );

      const freshness =
        0.6 + 0.4 / (1 + Math.max(0, now - post.activity) / 1_800_000);

      const relevance = Math.max(
        0,
        (domainMatch + authorScore + bonus) * freshness,
      );

      const passes =
        mandatory ||
        agent.lead ||
        (relevance >= (interest?.threshold ?? 0.34) &&
          (domainMatch >= 0.18 || authorScore >= 0.28));

      const reasons = [];

      if (pending) reasons.push("Tagged by operator");

      if (current) reasons.push("Active task");

      if (tagged) reasons.push("Tagged by orchestrator");

      if (participating) reasons.push("Active thread");

      if (fallback) reasons.push("Best fit for open ask");

      if (agent.lead && !mandatory)
        reasons.push(
          !post.author
            ? "Operator post"
            : asks
              ? "Worker suggestion or question"
              : "Worker update",
        );

      if (persona.length)
        reasons.push(
          `Matches responsibilities: ${persona.slice(0, 3).join(", ")}`,
        );

      if (ongoing.length)
        reasons.push(`Matches ongoing work: ${ongoing.slice(0, 3).join(", ")}`);

      if (related.length)
        reasons.push(`Recent interests: ${related.slice(0, 3).join(", ")}`);

      if (authorScore > 0)
        reasons.push(
          `Collaborator: ${authorName ? `@${authorName}` : "Operator"}`,
        );

      const priority = pending
        ? 10
        : current
          ? 9
          : tagged
            ? 8
            : open
              ? post.author
                ? 7
                : 7.5
              : agent.lead && post.author && asks
                ? 6
                : participating
                  ? 5
                  : 4;

      const score =
        (unseen || mandatory ? priority : 0) +
        (0.8 * relevance) / (1 + relevance) +
        0.1 * freshness;

      return { passes, mandatory, score, relevance, reasons, terms };
    };
  };
}

const feedback = {
  post: { term: 0.55, author: 0, thread: 1.2, threshold: 0 },
  claim: { term: 1, author: 0.35, thread: 1.5, threshold: -0.015 },
  complete: { term: 0.6, author: 0, thread: 0, threshold: 0 },
  reply: { term: 0.7, author: 0.25, thread: 1, threshold: -0.01 },
  like: { term: 0.75, author: 0.25, thread: 0, threshold: -0.015 },
  dislike: { term: -0.85, author: -0.35, thread: 0, threshold: 0.03 },
  undislike: { term: 0.5, author: 0.2, thread: 0, threshold: 0 },
  react: { term: 0.35, author: 0.15, thread: 0, threshold: 0 },
  unlike: { term: -0.25, author: -0.1, thread: 0, threshold: 0 },
  unreact: { term: -0.25, author: -0.1, thread: 0, threshold: 0 },
  release: { term: -0.5, author: -0.1, thread: 0, threshold: 0 },
};

type Event =
  | { type: "served"; posts: Infer<typeof servedPost>[] }
  | { type: "skip_flush" }
  | { type: keyof typeof feedback; post: Content; body?: string };

function strongest<T extends { weight: number }>(entries: T[], limit: number) {
  return entries
    .filter(({ weight }) => Math.abs(weight) >= 0.04)
    .toSorted((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    .slice(0, limit);
}

export function adaptInterest(
  previous: Interest | undefined,
  event: Event,
  now: number,
) {
  const factor = decay(previous, now);

  const terms = new Map(
    previous?.terms.map(({ key, weight }) => [key, weight * factor]),
  );

  const authors = new Map(
    previous?.authors.map(({ id, weight }) => [id, weight * factor]),
  );

  const threads = new Map(
    previous?.threads.map((item) => [
      item.postId,
      { ...item, weight: item.weight * factor },
    ]),
  );

  const served = new Map(previous?.served?.map((item) => [item.postId, item]));
  let engaged = previous?.engaged ?? 0;
  let skipped = previous?.skipped ?? 0;
  let threshold = previous?.threshold ?? 0.34;

  const adjust = (keys: string[], term: number, id: string, author: number) => {
    for (const key of keys)
      terms.set(key, clamp((terms.get(key) ?? 0) + term, -1.2, 4));

    if (author) authors.set(id, clamp((authors.get(id) ?? 0) + author, -1, 3));
  };

  if (event.type === "served") {
    for (const item of event.posts) served.set(item.postId, item);
  } else if (event.type === "skip_flush") {
    for (const item of served.values()) {
      adjust(item.terms, -0.22, item.author, -0.1);

      skipped++;

      threshold += 0.02;
    }

    served.clear();
  } else {
    const { type, post, body } = event;
    const change = feedback[type];
    const reply = type === "complete" || type === "reply" ? body : undefined;

    adjust(
      postTerms(post, reply),
      change.term,
      post.author ?? "operator",
      change.author,
    );

    if (change.thread)
      threads.set(post._id, {
        postId: post._id,
        weight: (threads.get(post._id)?.weight ?? 0) + change.thread,
        at: now,
      });

    if (
      type === "dislike" ||
      (change.term > 0 && type !== "post" && type !== "undislike")
    ) {
      served.delete(post._id);

      if (type === "dislike") skipped++;
      else engaged++;

      threshold += change.threshold;
    }
  }

  return {
    terms: strongest(
      Array.from(terms, ([key, weight]) => ({ key, weight })),
      64,
    ),
    authors: strongest(
      Array.from(authors, ([id, weight]) => ({ id, weight })),
      16,
    ),
    threads: strongest([...threads.values()], 24),
    ...(served.size ? { served: [...served.values()].slice(-8) } : {}),
    threshold: clamp(threshold, 0.24, 0.62),
    engaged,
    skipped,
    updated: now,
  } satisfies Interest;
}

export function summarizeInterest({
  terms,
  engaged,
  skipped,
  threshold,
}: Interest) {
  const topTerms: string[] = [];
  const mutedTerms: string[] = [];

  for (const { key, weight } of terms) {
    const list = weight > 0 ? topTerms : mutedTerms;

    if (list.length < 8) list.push(key);
  }

  return { topTerms, mutedTerms, engaged, skipped, threshold };
}
