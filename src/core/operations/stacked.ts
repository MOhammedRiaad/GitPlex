import type { Ref, RepoState } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import type { PlanContext } from './context';
import { openElsewhere } from './planWorktrees';
import { leftBehind } from './planning';

/**
 * Branches that are built on commits which get rewritten. People stack them to split work into parts, and
 * then all of them should move together. Git calls that updating refs.
 */
export interface Stack {
  /** Names of the branches that can come along, to offer it. */
  stacked: string[];
  /** Those that do, because the user said so. */
  moving: Ref[];
  warnings: string[];
}

export function readStack({ state, gitVersion }: Pick<PlanContext, 'state' | 'gitVersion'>, rewritten: ReadonlySet<string>, along = false): Stack {
  const movable = versionAtLeast(gitVersion, 2, 38) ? state.refs.filter((ref) => canMove(ref, state) && rewritten.has(ref.oid)) : [];
  const moving = along ? movable : [];
  const published = moving.filter((ref) => ref.upstream && !ref.upstreamGone).map((ref) => `“${ref.name}”`);
  return {
    stacked: movable.map((ref) => ref.name),
    moving,
    warnings: [
      ...leftBehind(state, rewritten, new Set(moving.map((ref) => ref.fullName))),
      ...(published.length > 0
        ? [`${published.slice(0, 5).join(', ')} ${published.length === 1 ? 'is' : 'are'} on a remote too, so you may have to force push ${published.length === 1 ? 'it' : 'them'} afterwards.`]
        : []),
    ],
  };
}

/** Git doesn’t move a branch that’s open in another folder, because the files there wouldn’t fit anymore. */
function canMove(ref: Ref, state: RepoState): boolean {
  return ref.kind === 'local' && ref.name !== state.head.branch && !openElsewhere(state, ref.name);
}

/** One line of the instructions for a rebase. */
export interface TodoLine {
  /** What Git gets. */
  run: string;
  /** The same for reading, when that’s different. */
  show?: string;
  /** The commit that this line builds again. Others belong to the line before them. */
  commit?: string;
  /** Whether it becomes part of the commit before it. */
  joins?: boolean;
  /** Whether the commit goes away. */
  drops?: boolean;
}

/**
 * Adds a line for each branch, after the last of the commits that it had. `order` has the commits as they
 * are now, oldest first. A commit that others get combined with is only done after those.
 */
export function withBranches(lines: readonly TodoLine[], moving: readonly Ref[], order: readonly string[]): TodoLine[] {
  const after = new Map<number, TodoLine[]>();
  for (const ref of moving) {
    const own = new Set(order.slice(0, order.indexOf(ref.oid) + 1));
    let last = lines.findLastIndex((line) => line.commit !== undefined && own.has(line.commit));
    // A commit further down can still become part of that one, when those between them go away.
    for (let next = last + 1; next < lines.length; next++) {
      const { commit, joins, drops } = lines[next]!;
      if (commit === undefined || joins) last = next;
      else if (!drops) break;
    }
    after.set(last, [...(after.get(last) ?? []), { run: `update-ref ${ref.fullName}` }]);
  }
  return [...(after.get(-1) ?? []), ...lines.flatMap((line, index) => [line, ...(after.get(index) ?? [])])];
}

export const toRun = (lines: readonly TodoLine[]) => lines.map((line) => line.run);
export const toShow = (lines: readonly TodoLine[]) => lines.map((line) => line.show ?? line.run);
