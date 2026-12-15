import { useState } from "react";

export interface ChunkTextProps {
  text: string;
  fresh?: boolean;
}

function chunks(text: string, start: number) {
  const size = Math.max(10, Math.ceil((text.length - start) / 16));
  const spaces = /\s+/gu;
  const result = [];

  for (let at = start; at < text.length;) {
    spaces.lastIndex = at + size;

    const end = spaces.test(text) ? spaces.lastIndex : text.length;

    result.push({ at, end, delay: result.length * 24 });

    at = end;
  }

  return result;
}

export function ChunkText({ text, fresh = false }: ChunkTextProps) {
  const [batch, setBatch] = useState(() => ({
    text,
    spans: fresh ? chunks(text, 0) : [],
    revision: 0,
  }));

  if (text !== batch.text) {
    const append = text.startsWith(batch.text);

    setBatch({
      text,
      spans: append
        ? [...batch.spans.slice(-12), ...chunks(text, batch.text.length)]
        : chunks(text, 0),
      revision: append ? batch.revision : batch.revision + 1,
    });

    return null;
  }

  const first = batch.spans.at(0);

  if (!first) return text;

  return (
    <>
      {text.slice(0, first.at)}
      {batch.spans.map(({ at, end, delay }) => (
        <span
          key={`${batch.revision}:${at}`}
          className="text-chunk"
          style={{ animationDelay: `${delay}ms` }}
          onAnimationEnd={
            end === text.length
              ? () => setBatch({ text, spans: [], revision: batch.revision })
              : undefined
          }
        >
          {text.slice(at, end)}
        </span>
      ))}
    </>
  );
}
