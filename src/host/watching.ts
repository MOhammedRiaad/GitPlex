import { basename, relative } from 'node:path';

/** Whether a changed file belongs to the repository’s own .git folder, which is watched separately. */
export function isInsideGitFolder(root: string, path: string): boolean {
  return relative(root, path).split(/[\\/]/)[0] === '.git';
}

/** Files that change while Git or Git UI works, and say nothing about the result. */
export function isOwnGitFile(path: string): boolean {
  const name = basename(path);
  return name.endsWith('.lock') || name.startsWith('git-ui-index-');
}
