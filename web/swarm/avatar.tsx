import { Crown } from "lucide-react";

const inks = ["#224ac8", "#b13e0b", "#006e63", "#7341a4", "#a1275b", "#415d12"];

export interface AvatarProps {
  name: string;
  size?: number;
  lead?: boolean;
}

export function Avatar({ name, size = 36, lead }: AvatarProps) {
  const dimension = `var(--avatar-size, ${size}px)`;

  let hash = 8123;

  for (const letter of name)
    hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0;

  const cells = [];

  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      const bit = row * 3 + Math.min(col, 4 - col);

      if ((hash >> bit) & 1 || (row === 2 && col === 2))
        cells.push(`M${col + 1} ${row + 1}h1v1h-1z`);
    }
  }

  return (
    <span
      className="avatar"
      data-lead={lead || undefined}
      style={{ width: dimension, height: dimension }}
    >
      <svg
        aria-hidden="true"
        width="100%"
        height="100%"
        viewBox="0 0 7 7"
        fill="currentColor"
        style={{ color: inks[hash % inks.length] }}
      >
        <rect width="7" height="7" rx="1.4" opacity=".105" />
        <path d={cells.join("")} />
      </svg>
      {lead && (
        <Crown
          aria-hidden="true"
          className="avatar-crown"
          fill="currentColor"
          strokeWidth={1.75}
        />
      )}
    </span>
  );
}
