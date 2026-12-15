import { useState } from "react";

export function useLiveEdge(latest: number | undefined) {
  const [initial, setInitial] = useState(latest);

  if ((latest === undefined) !== (initial === undefined)) setInitial(latest);

  return initial ?? Infinity;
}
