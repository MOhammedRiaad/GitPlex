const COLORS = ['blue', 'orange', 'green', 'purple', 'red', 'yellow'];

/** The theme color of a lane in the graph. */
export function laneColor(index: number): string {
  return `var(--vscode-charts-${COLORS[index % COLORS.length]})`;
}

/** Always the same color for the same person. */
export function personColor(email: string): string {
  let hash = 0;
  for (const character of email.trim().toLowerCase()) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  return laneColor(hash);
}

/** Up to two letters that stand for a name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const picked = words.length > 1 ? [words[0]!, words.at(-1)!] : words;
  return picked.map((word) => [...word][0]!.toUpperCase()).join('') || '?';
}
