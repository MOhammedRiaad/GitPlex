import type { RebaseItem } from '../../shared/types';

/** The position of the oldest commit that gets rewritten, or -1 when nothing changes. */
export function firstRewritten(items: readonly RebaseItem[], original: readonly { oid: string }[]): number {
  return items.findIndex((item, index) => item.action !== 'pick' || item.commit !== original[index]?.oid);
}
