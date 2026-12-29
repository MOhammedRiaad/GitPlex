import type { OperationRequest, RepoState } from '../../shared/types';
import { SKIP_LIST } from '../git/blame';
import type { PlanContext } from './context';
import { accept, type Planned, refuse, step } from './planning';

/**
 * Tracked files with changes that Git should leave alone, such as a setting that’s only right on this
 * computer. Git has a mark for that. With it, Git refuses to replace the file, but still does when a
 * command names it.
 */
export function planKeepToYourself({ path, keep }: Extract<OperationRequest, { type: 'keepToYourself' }>, { state }: PlanContext): Planned {
  const kept = state.kept.includes(path);
  if (!keep) {
    if (!kept) return refuse(`You don’t keep “${path}” to yourself.`);
    return accept({
      title: 'Show your changes again',
      summary: `Lists your changes to “${path}” again, so that you can commit, stash or discard them. The file stays as it is.`,
      steps: [step(['update-index', '--no-skip-worktree', '--', path], 'Takes the mark away.')],
      risk: 'routine',
      undo: { available: false, note: 'You can keep them to yourself again at any time.' },
      confirmLabel: 'Show changes',
      doneMessage: `Your changes to ${path} are in the list again.`,
      restorePoint: false,
      state,
    });
  }
  if (kept) return refuse(`You already keep “${path}” to yourself.`);
  if (state.sparse) {
    return refuse('Only some folders of this project are on your disk, and Git uses the same mark for the hidden ones.', 'Show all folders under Project setup first.');
  }
  if (state.staged.some((file) => file.path === path || file.origPath === path)) {
    return refuse(`“${path}” has staged changes.`, 'Commit or unstage them first.');
  }
  const file = state.unstaged.find((candidate) => candidate.path === path);
  if (file?.kind === 'untracked') return refuse(`Git doesn’t track “${path}” yet.`, 'Ignore it instead.');
  if (file?.submodule) return refuse(`“${path}” is a repository of its own.`);
  if (file?.kind !== 'modified') return refuse(`“${path}” has no changes to keep to yourself.`);
  return accept({
    title: 'Keep changes to yourself',
    summary: `Leaves your version of “${path}” on this computer, and out of commits. Git stops listing it as changed, and others keep the version they have.`,
    steps: [step(['update-index', '--skip-worktree', '--', path], 'Marks the file, so that Git leaves it alone.')],
    risk: 'safe',
    warnings: ['When someone else changes this file, Git can’t bring that in over yours. GitPlex tells you then, and you show your changes again first.'],
    undo: { available: false, note: 'You can show your changes again at any time.' },
    confirmLabel: 'Keep to yourself',
    doneMessage: `You keep your changes to ${path} to yourself.`,
    restorePoint: false,
    state,
  });
}

/** Files that an action is about, where Git wouldn’t protect somebody’s own version. */
export function namedPaths(request: OperationRequest, state: RepoState): readonly string[] {
  switch (request.type) {
    case 'renameFile':
    case 'setRunnable':
    case 'ignore':
    case 'removeFromHistory':
      return [request.path];
    case 'skipInBlame':
      return [SKIP_LIST];
    case 'showFolders':
      // Hiding folders uses the same mark, and would mix them up.
      return state.kept;
    default:
      return [];
  }
}
