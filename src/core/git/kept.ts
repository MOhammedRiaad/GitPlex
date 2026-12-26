/** Of the files somebody keeps to themselves, the ones at these paths, in them or above them. */
export function keptAmong(kept: readonly string[], paths: Iterable<string>): string[] {
  if (kept.length === 0) return [];
  const all = [...paths].map((path) => path.replace(/\/$/, ''));
  const exact = new Set(all);
  return kept.filter((file) => {
    const parts = file.split('/');
    return parts.some((_, index) => exact.has(parts.slice(0, index + 1).join('/'))) || all.some((path) => path.startsWith(`${file}/`));
  });
}

export function describeKept(paths: readonly string[]): { problem: string; suggestion: string } {
  const listed = paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` and ${paths.length - 5} more` : '');
  return {
    problem: `You keep your own version of ${listed}, and this would change ${paths.length === 1 ? 'it' : 'them'}.`,
    suggestion: 'Under “Kept to yourself”, show your changes again. Then commit, stash or discard them, and try again.',
  };
}
