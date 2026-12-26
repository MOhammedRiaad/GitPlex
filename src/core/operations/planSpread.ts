import type { OperationRequest } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import { showBlock, spreadCommands, type SpreadGroup } from '../git/spread';
import type { PlanContext } from './context';
import { accept, countFiles, type Planned, PUBLISHED_WARNING, refuse, step, UNDO_YES } from './planning';
import { readStack } from './stacked';

/** Enough to recognize a change. */
const MAX_SHOWN = 40;

/** Puts each staged change into the commit that last changed the same lines. */
export function planSpreadChanges({ pushed, along }: Extract<OperationRequest, { type: 'spreadChanges' }>, context: PlanContext): Planned {
  const { state, spread, gitVersion } = context;
  if (state.staged.length === 0) return refuse('Nothing is staged.', 'Stage the fixes that belong in older commits first.');
  if (!state.head.oid || !spread) return refuse('There are no commits yet.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve them first.');
  const { candidates, groups, left, rebuild, published, id } = spread;
  const others = pushed ? '' : ' You can also include commits that are already on a remote.';
  if (candidates === 0) {
    return pushed
      ? refuse('There are no commits here that can change. Merges and what’s before them can’t, and neither can commits of the main branch while you’re on another one.')
      : refuse('Every commit here is already on a remote, or it’s a merge.', 'Make a new commit instead, or include commits that are on a remote.');
  }
  if (groups.length === 0) {
    return refuse('None of these changes belong to lines that your latest commits changed.', `Make a new commit for them, or choose an older commit yourself.${others}`);
  }
  const stack = readStack(context, new Set(rebuild.commits.map(({ oid }) => oid)), along);
  const { build, move } = spreadCommands({ supports: (major, minor) => versionAtLeast(gitVersion, major, minor) });
  const count = groups.length === 1 ? '1 commit' : `${groups.length} commits`;
  return accept({
    title: 'Spread changes over older commits',
    summary: `Puts each staged change into the commit that last changed the same lines. ${count} get${groups.length === 1 ? 's' : ''} changes, and Git builds ${
      rebuild.commits.length === 1 ? 'it' : `the newest ${rebuild.commits.length}`
    } again. Your files stay exactly as they are.`,
    steps: [
      step(build, 'Builds the commits again, with your changes where those lines were at the time. Messages, authors and dates stay, but signatures don’t. It’s the same as git commit --fixup for each commit and then git rebase --autosquash, but it can’t stop at conflicts.'),
      step(move, 'Moves your branch to the new commits.'),
    ],
    spread: { rebuild, refs: stack.moving.map(({ fullName, oid }) => ({ fullName, oid })) },
    risk: 'caution',
    warnings: [
      ...(left.length > 0 ? [`Some changes in ${countFiles(left)} don’t belong to one of these commits, and stay staged: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}.`] : []),
      ...(published ? [PUBLISHED_WARNING] : []),
      ...stack.warnings,
    ],
    groups: { heading: 'What goes where', items: groups.map(describeGroup) },
    stacked: stack.stacked,
    undo: UNDO_YES,
    seal: id,
    confirmLabel: 'Spread changes',
    label: `Spread changes over ${count}`,
    doneMessage: `Added your changes to ${count}.${left.length > 0 ? ' The rest is still staged.' : ''}`,
    state,
  });
}

function describeGroup({ commit, files }: SpreadGroup) {
  const lines = files.flatMap(({ path, blocks }) => [path, ...blocks.flatMap(showBlock)]);
  const more = lines.length - MAX_SHOWN;
  return {
    title: commit.subject || '(no message)',
    detail: files.map(({ path }) => path).join(', '),
    lines: more > 1 ? [...lines.slice(0, MAX_SHOWN), `and ${more} more lines`] : lines,
  };
}
