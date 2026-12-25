import { basename, relative } from 'node:path';

/** Files in the Git folder that say something about the state we show, as a glob pattern. */
export const GIT_FILES = `{${[
  'HEAD',
  'index',
  'packed-refs',
  'config',
  'config.worktree',
  'info/sparse-checkout',
  'hooks/*',
  'modules/**/HEAD',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
  'rebase-merge',
  'rebase-apply',
  'refs/**',
  'logs/refs/stash',
  'worktrees/*',
  'worktrees/*/HEAD',
  'worktrees/*/gitdir',
  'worktrees/*/locked',
].join(',')}}`;

/** Whether a changed file belongs to the repository’s own .git folder, which is watched separately. */
export function isInsideGitFolder(root: string, path: string): boolean {
  return relative(root, path).split(/[\\/]/)[0] === '.git';
}

/** Files that change while Git or Git UI works, and say nothing about the result. */
export function isOwnGitFile(path: string): boolean {
  const name = basename(path);
  return name.endsWith('.lock') || name.startsWith('git-ui-');
}
