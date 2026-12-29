import { branchNameConflict, branchNameProblem } from '../../shared/branchName';
import type { RepoState, Worktree } from '../../shared/types';
import { findRef, type PlanContext } from './context';
import { accept, countCommits, countFiles, localNames, type Planned, refuse, step } from './planning';

/** Folders that let you have several branches open at once, which Git calls worktrees. */

/** What the planner needs to know about the folder in a request. */
export interface FolderFacts {
  path: string;
  exists: boolean;
  /** Set when it’s one of this repository’s folders. */
  tree: Worktree | null;
  /** Files with uncommitted changes. */
  changes: string[];
  /** Files and folders Git ignores, which nothing could bring back. */
  ignored: string[];
  /** Something such as a merge that stopped halfway there. */
  inProgress: string | null;
}

/** The folder that has this branch open, unless it’s the current one. */
export function openElsewhere(state: RepoState, branch: string): Worktree | null {
  return state.worktrees.find((tree) => tree.branch === branch && !tree.current) ?? null;
}

export function defaultFolder(project: string, branch: string): string {
  const slug = branch.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '');
  return `${project}-${slug || 'copy'}`;
}

/** Why a folder can’t have this name. The same rules everywhere, so projects move between computers. */
export function folderNameProblem(name: string): string | null {
  if (/[\\/]/.test(name)) return 'Enter only a name. The folder is created next to this project.';
  // eslint-disable-next-line no-control-regex
  if (/[<>:"|?*\u0000-\u001f]/.test(name)) return 'Folder names can’t contain < > : " | ? or *.';
  if (/^\.+$/.test(name) || /[. ]$/.test(name)) return 'Folder names can’t end with a dot or a space.';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return `Windows doesn’t allow a folder named “${name}”.`;
  return name.length > 200 ? 'This name is too long.' : null;
}

export function planAddWorktree(
  request: { branch: string; create: boolean; folder: string },
  { state, folder }: PlanContext,
): Planned {
  const { branch, create } = request;
  if (!state.head.oid) return refuse('Make your first commit before you add a folder.');
  if (create) {
    const problem = branchNameProblem(branch) ?? branchNameConflict(branch, localNames(state));
    if (problem) return refuse(problem);
  } else {
    if (branch.startsWith('-')) return refuse(`The branch name “${branch}” starts with a dash, so GitPlex won’t open it in a folder.`);
    if (!findRef(state, 'local', branch)) return refuse(`There’s no branch named “${branch}”.`);
    const other = openElsewhere(state, branch);
    if (other) return refuse(`“${branch}” is already open in the folder “${other.name}”.`);
    if (state.head.branch === branch) return refuse(`“${branch}” is open in this folder.`, 'Choose another branch.');
  }
  const problem = folderNameProblem(request.folder.trim());
  if (problem) return refuse(problem);
  if (!folder) return refuse('The place for the new folder wasn’t found.');
  if (folder.path.startsWith('-')) return refuse('Folder names can’t start with a dash.');
  if (folder.exists) return refuse(`There’s already something at “${folder.path}”.`, 'Choose another folder name.');
  return accept({
    title: create ? 'Create a branch in its own folder' : 'Open a branch in its own folder',
    summary: `Creates the folder “${folder.path}” with the files of “${branch}”. You can work on both at the same time, and they share one history.`,
    steps: [
      step(
        ['worktree', 'add', ...(create ? ['-b', branch] : []), folder.path, ...(create ? [] : [branch])],
        create ? 'Creates the branch and a folder for it.' : 'Creates a folder and checks out the branch there.',
      ),
    ],
    risk: 'safe',
    undo: { available: false, note: 'To take it back, remove the folder from the list. This folder doesn’t change.' },
    confirmLabel: 'Create folder',
    doneMessage: `Created a folder for ${branch}. Open it from the list of folders.`,
    restorePoint: false,
    state,
  });
}

export function planRemoveWorktree({ state, folder, orphans }: PlanContext): Planned {
  const tree = folder?.tree;
  if (!tree) return refuse('That folder isn’t part of this repository.');
  if (tree.current) return refuse('This is the folder you’re in.', 'Remove it from another one of its folders.');
  if (tree.main) return refuse('This folder holds the repository itself, so it can’t be removed.');
  if (tree.locked) {
    return refuse(`“${tree.name}” is locked, so Git won’t remove it.`, 'Run “git worktree unlock” first if you’re sure.');
  }
  const { path, changes, ignored, inProgress } = folder;
  if (inProgress) return refuse(`A ${inProgress} is in progress in “${tree.name}”.`, 'Open that folder and finish it first.');
  if (changes.length > 0) {
    return refuse(
      `“${tree.name}” has uncommitted changes in ${countFiles(changes)}.`,
      'Open that folder and commit, stash or discard them first.',
    );
  }
  const losesCommits = orphans.total > 0;
  return accept({
    title: 'Remove a folder',
    summary: tree.missing
      ? `The folder “${path}” is already gone. This makes Git forget about it.`
      : `Deletes the folder “${path}”.${tree.branch ? ` The branch “${tree.branch}” and its commits stay.` : ''}`,
    steps: [step(['worktree', 'remove', path], 'Deletes the folder and Git’s notes about it.')],
    risk: ignored.length > 0 || losesCommits ? 'danger' : 'safe',
    warnings: [
      ...(ignored.length > 0
        ? ['Files that Git ignores, such as local settings, get deleted too. Nothing can bring them back.']
        : []),
      ...(losesCommits ? [`You’ll lose ${countCommits(orphans.total)} that no branch holds.`] : []),
    ],
    ...(ignored.length > 0 ? { files: { heading: 'Ignored files that get deleted', paths: ignored } } : {}),
    ...(losesCommits ? { commits: { heading: 'Commits not on any branch', ...orphans } } : {}),
    undo: {
      available: false,
      note: tree.branch
        ? `You can open “${tree.branch}” in a new folder again, but its undo history is gone.`
        : 'You can’t undo this.',
    },
    confirmLabel: tree.missing ? 'Forget folder' : 'Remove folder',
    doneMessage: `Removed the folder ${tree.name}.`,
    restorePoint: false,
    state,
  });
}
