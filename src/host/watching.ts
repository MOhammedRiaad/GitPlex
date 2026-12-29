import { basename, relative } from 'node:path';

/**
 * Files in the Git folder that say something about the state we show, as a glob pattern. When a whole folder
 * goes away, VS Code only mentions that folder, so those that can are here too.
 */
export const GIT_FILES = `{${[
  'HEAD',
  'index',
  'packed-refs',
  'reftable/**',
  'config',
  'config.worktree',
  'info/sparse-checkout',
  'hooks',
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
  'worktrees',
  'worktrees/*',
  'worktrees/*/HEAD',
  'worktrees/*/gitdir',
  'worktrees/*/locked',
].join(',')}}`;

/** Whether a changed file belongs to the repository’s own .git folder, which is watched separately. */
export function isInsideGitFolder(root: string, path: string): boolean {
  const first = relative(root, path).split(/[\\/]/)[0] ?? '';
  return process.platform === 'win32' || process.platform === 'darwin' ? first.toLowerCase() === '.git' : first === '.git';
}

/** Files that change while Git or GitPlex works, and say nothing about the result. */
export function isOwnGitFile(path: string): boolean {
  const normalized = path.replaceAll('\\', '/');
  if (normalized.includes('/refs/worktree/gitplex/')) return true;
  const name = basename(path);
  return name.endsWith('.lock') || name.startsWith('gitplex-');
}
