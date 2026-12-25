import { type ReactNode, useState } from 'react';

/** Enough to look through. Tens of thousands of entries at once would freeze the view. */
export const FIRST = 500;

/** The first part of a long list, and a last entry that shows more of it. */
export function useLongList<T>(items: readonly T[]): [readonly T[], ReactNode] {
  const [limit, setLimit] = useState(FIRST);
  const left = items.length - limit;
  if (left <= 0) return [items, null];
  return [
    items.slice(0, limit),
    <li key="more" className="show-more">
      <button type="button" className="link" onClick={() => setLimit(limit + FIRST)}>
        Show {Math.min(left, FIRST)} more
      </button>
      <span className="hint">{left.toLocaleString('en')} not shown</span>
    </li>,
  ];
}
