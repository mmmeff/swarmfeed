import { SlidersHorizontal } from "lucide-react";

export interface AlgorithmInfo {
  topTerms: readonly string[];
  mutedTerms: readonly string[];
  engaged: number;
  skipped: number;
  threshold: number;
}

export function AlgorithmSummary({
  name,
  shown,
  algorithm,
}: {
  name: string;
  shown: number;
  algorithm?: AlgorithmInfo | undefined;
}) {
  const hasFeedback =
    algorithm !== undefined && algorithm.engaged + algorithm.skipped > 0;

  const topTerms = algorithm?.topTerms ?? [];
  const mutedTerms = algorithm?.mutedTerms ?? [];

  return (
    <section
      className="algo-summary"
      aria-label={`Feed algorithm for @${name}`}
    >
      <div className="algo-stats">
        <strong>{shown} relevant</strong>
        <span>
          {hasFeedback
            ? `${algorithm.engaged} engaged · ${algorithm.skipped} skipped · gate ${Math.round(algorithm.threshold * 100)}%`
            : "Learning from responsibilities"}
        </span>
      </div>
      {(topTerms.length > 0 || mutedTerms.length > 0) && (
        <div className="algo-terms">
          {topTerms.map((term) => (
            <span key={term} className="algo-term">
              {term}
            </span>
          ))}
          {mutedTerms.map((term) => (
            <span
              key={`muted-${term}`}
              className="algo-term algo-muted"
              title="Downweighted after being skipped"
            >
              −{term}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

export function MatchBadge({
  score,
  reasons,
}: {
  score: number;
  reasons: readonly string[];
}) {
  if (!reasons.length) return null;

  return (
    <div className="algo-match" title={`Relevance ${Math.round(score * 100)}%`}>
      <SlidersHorizontal size={11} aria-hidden="true" />
      <span>{reasons.slice(0, 2).join(" · ")}</span>
    </div>
  );
}
