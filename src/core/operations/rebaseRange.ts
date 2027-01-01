import type { RebaseItem } from '../../shared/types';

/** A commit that gets the message it has stays as it is. */
export function keepSameMessages(items: readonly RebaseItem[], same: ReadonlySet<string> = new Set()): RebaseItem[] {
  return items.map((item) => (item.action === 'reword' && same.has(item.commit) ? { commit: item.commit, action: 'pick' } : item));
}

/** The position of the oldest commit that gets rewritten, or -1 when nothing changes. */
export function firstRewritten(items: readonly RebaseItem[], original: readonly { oid: string }[]): number {
  const changed = items.findIndex((item, index) => item.action !== 'pick' || item.commit !== original[index]?.oid);
  if (changed <= 0) return changed;
  // What gets combined changes the commit before it too.
  const next = items.slice(changed).find((item) => item.action !== 'drop');
  return next?.action === 'squash' || next?.action === 'fixup' ? changed - 1 : changed;
}
