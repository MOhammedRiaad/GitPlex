import type { RepoState } from './types';
import { visible } from './visible';

export interface ChangeCount {
  value: number;
  tooltip: string;
}

/**
 * How many files have changes, and what to say about them, or null without any. The repository is named when
 * several are open, because only one of them is counted.
 */
export function changeCount({ staged, unstaged, conflicted }: Pick<RepoState, 'staged' | 'unstaged' | 'conflicted'>, repository?: string): ChangeCount | null {
  const value = new Set([...staged, ...unstaged, ...conflicted].map((file) => file.path)).size;
  if (value === 0) return null;
  // A file that was edited again after staging isn’t called staged, because a commit would leave that edit out.
  const later = new Set([...unstaged, ...conflicted].map((file) => file.path));
  const ready = new Set(staged.map((file) => file.path).filter((path) => !later.has(path))).size;
  const conflicts = new Set(conflicted.map((file) => file.path)).size;

  const parts = [`${value} changed ${value === 1 ? 'file' : 'files'}${repository === undefined ? '' : ` in ${visible(repository)}`}`];
  if (ready === value) parts.push(value === 1 ? 'staged' : 'all staged');
  else if (ready > 0) parts.push(`${ready} of them staged`);
  if (conflicts > 0) parts.push(value === 1 ? 'with a conflict' : `${conflicts} with ${conflicts === 1 ? 'a conflict' : 'conflicts'}`);
  return { value, tooltip: parts.join(', ') };
}
