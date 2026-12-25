import { access, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Worktree } from '../../shared/types';
import type { Repository } from './repository';

export interface ListedWorktree extends Omit<Worktree, 'name' | 'current'> {
  bare: boolean;
}

/** Parses `git worktree list --porcelain`, with NUL characters or line breaks between the lines. */
export function parseWorktrees(output: string): ListedWorktree[] {
  const normalized = output.includes('\0') ? output : output.replaceAll('\r\n', '\n');
  const separator = normalized.includes('\0') ? '\0' : '\n';
  return normalized
    .split(separator + separator)
    .map((entry) => entry.split(separator).filter(Boolean))
    .filter((lines) => lines.length > 0)
    .map((lines, index) => {
      const value = (key: string) => {
        const line = lines.find((candidate) => candidate === key || candidate.startsWith(`${key} `));
        return line === undefined ? null : line.slice(key.length + 1);
      };
      return {
        path: value('worktree') ?? '',
        branch: value('branch')?.replace(/^refs\/heads\//, '') ?? null,
        // Before the first commit, Git writes only zeros.
        commit: value('HEAD')?.replace(/^0+$/, '') || null,
        main: index === 0,
        bare: value('bare') !== null,
        locked: value('locked') !== null,
        missing: value('prunable') !== null,
      };
    });
}

/** Every folder of the repository, starting with the one it was created in. */
export async function listWorktrees(repo: Repository): Promise<(Worktree & { bare: boolean })[]> {
  // Older versions can’t separate with NUL, and don’t say when a folder is missing.
  const { stdout } = await repo.read(['worktree', 'list', '--porcelain', ...(repo.supports(2, 36) ? ['-z'] : [])]);
  const here = await realPath(repo.root);
  return Promise.all(
    parseWorktrees(stdout).map(async (tree) => ({
      ...tree,
      name: basename(tree.path),
      current: (await realPath(tree.path)) === here,
      missing: tree.missing || !(await exists(tree.path)),
    })),
  );
}

/** What to show. Most repositories have one folder, and checking for that is cheaper than asking Git. */
export async function readWorktrees(repo: Repository): Promise<Worktree[]> {
  if (!(await exists(join(repo.commonDir, 'worktrees')))) return [];
  const all = await listWorktrees(repo);
  return all.length < 2 ? [] : all.filter((tree) => !tree.bare).map(({ bare: _bare, ...tree }) => tree);
}

async function realPath(path: string): Promise<string> {
  const resolved = await realpath(path).catch(() => path);
  return process.platform === 'win32' ? resolved.replaceAll('\\', '/').toLowerCase() : resolved;
}

export function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
