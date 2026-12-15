import { code } from "@streamdown/code";
import { useCallback, useMemo, useState } from "react";
import type { AllowElement, Components, ExtraProps } from "streamdown";
import { defaultRehypePlugins, Streamdown } from "streamdown";
import { MentionPill } from "./mentions/mention-pill.tsx";
import type { Bot, Project } from "./types.ts";

const plugins = { code };

const animation = {
  animation: "ink",
  duration: 250,
  easing: "cubic-bezier(0.2, 0.7, 0.3, 1)",
  stagger: 38,
  maxBacklogMs: 480,
};

const controls = {
  code: { copy: true, download: false },
  table: false,
  mermaid: false,
  image: false,
};

const elements = [
  "p",
  "span",
  "br",
  "strong",
  "em",
  "del",
  "a",
  "ol",
  "ul",
  "li",
  "hr",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "sup",
  "sub",
  "input",
];

type HastParent = NonNullable<Parameters<AllowElement>[2]>;

function mentionRendering(
  bots: readonly Bot[],
  projectId: Project["_id"] | undefined,
) {
  const byName = new Map(
    bots.map((bot) => [bot.profile.name.toLowerCase(), bot]),
  );

  const names = [...byName.keys()]
    .toSorted((a, b) => b.length - a.length)
    .map(RegExp.escape);

  const pattern = new RegExp(`(?<!\\w)@(?:${names.join("|")})(?!\\w)`, "giu");

  function transform(parent: HastParent) {
    for (let i = parent.children.length - 1; i >= 0; i--) {
      const child = parent.children[i];

      if (child?.type === "element") {
        if (!["code", "pre", "a"].includes(child.tagName)) transform(child);

        continue;
      }

      if (child?.type !== "text" || !child.value.includes("@")) continue;

      const parts: NonNullable<ExtraProps["node"]>["children"] = [];
      let start = 0;

      for (const match of child.value.matchAll(pattern)) {
        const bot = byName.get(match[0].slice(1).toLowerCase());

        if (!bot) continue;

        if (match.index > start)
          parts.push({
            type: "text",
            value: child.value.slice(start, match.index),
          });

        parts.push({
          type: "element",
          tagName: "span",
          properties: { "data-mention": bot.profile.name },
          children: [{ type: "text", value: `@${bot.profile.name}` }],
        });

        start = match.index + match[0].length;
      }

      if (start === 0) continue;

      if (start < child.value.length)
        parts.push({ type: "text", value: child.value.slice(start) });

      parent.children.splice(i, 1, ...parts);
    }
  }

  const components: Components = {
    span({ node, ...props }) {
      const name = node?.properties["data-mention"];
      const bot = typeof name === "string" && byName.get(name.toLowerCase());

      return bot ? (
        <MentionPill bot={bot} projectId={projectId} />
      ) : (
        <span {...props} />
      );
    },
  };

  return {
    components,
    rehypePlugins: [...Object.values(defaultRehypePlugins), () => transform],
  };
}

export interface MarkdownProps {
  body: string;
  live?: boolean;
  fresh?: boolean;
  bots?: readonly Bot[];
  projectId?: Project["_id"];
}

export function Markdown({
  body,
  live = false,
  fresh = false,
  bots,
  projectId,
}: MarkdownProps) {
  const mentionBots = body.includes("@") ? bots : undefined;

  const mentions = useMemo(
    () =>
      mentionBots?.length
        ? mentionRendering(mentionBots, projectId)
        : undefined,
    [mentionBots, projectId],
  );

  const [streaming] = useState(fresh || live);
  const [arriving, setArriving] = useState(fresh && !live);
  const started = useCallback(() => setArriving(false), []);

  return (
    <Streamdown
      className={live ? "stream-markdown incoming" : "stream-markdown"}
      mode={streaming ? "streaming" : "static"}
      animated={streaming ? animation : false}
      isAnimating={live || arriving}
      onAnimationStart={started}
      parseIncompleteMarkdown={live}
      plugins={plugins}
      controls={controls}
      allowedElements={elements}
      {...mentions}
      skipHtml
      urlTransform={(url) => (/^https?:\/\//iu.test(url) ? url : "")}
    >
      {body}
    </Streamdown>
  );
}
