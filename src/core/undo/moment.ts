import { copyFile, lstat, rm, stat, utimes } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { FileChange, InProgressKind } from '../../shared/types';
import { type BisectSnapshot, readBisectSnapshot } from '../git/bisect';
import type { Repository } from '../git/repository';
import type { RunOptions } from '../git/runner';
import { mapLimit } from '../git/safePath';

/** One `branch.<name>.<key>` setting. */
export type BranchSetting = [branch: string, key: string, value: string];

/** A stash, with the text Git shows for it. */
export interface StashRef {
  oid: string;
  message: string;
}

/** Everything needed to return a repository to how it was at one point in time. */
export interface Moment {
  /** Full name of the checked-out branch, or null when HEAD is detached. */
  headRef: string | null;
  headOid: string | null;
  /** Branches, tags and notes, by full name. */
  refs: Map<string, string>;
  settings: BranchSetting[];
  inProgress: InProgressKind | null;
  /** Newest first. */
  stashes: StashRef[];
  /** The search for a broken commit, if one is going on. */
  bisect: BisectSnapshot | null;
  /** Staged content, or null while there are unresolved conflicts. */
  indexTree: string | null;
  /** Content of the files on disk, including untracked ones, and ignored ones only when the action would replace them. */
  worktreeTree: string;
  /** Untracked files that were too large to include. */
  skipped: string[];
  /** Untracked files that are included. */
  untracked: string[];
  /** Files and whole folders that Git ignores. Folders end with a slash. Empty after an action, where nothing needs it. */
  ignored: string[];
  /** Files that are part of the project but not on disk, because only some folders are shown. */
  hidden: ReadonlySet<string>;
}

/** Settings for our own bookkeeping, so it can’t trigger hooks or depend on user settings. */
const INTERNAL_CONFIG = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.safecrlf=false',
  '-c',
  'i18n.commitEncoding=UTF-8',
] as const;

export function runInternal(repo: Repository, args: readonly string[], options?: RunOptions) {
  // Git LFS installs its hooks in this folder whenever it reads or writes a file. Below a file there
  // can’t be a folder, so it finds nowhere to put them. On Windows, it would create /dev/null.
  const noHooks = `core.hooksPath=${repo.gitDir}/HEAD`;
  return repo.run(['-c', noHooks, ...INTERNAL_CONFIG, ...args], options);
}

/**
 * Records the current state without changing any file, the index or any branch.
 *
 * An action can change which files Git ignores, for example with another .gitignore. Files that are
 * only ignored now, or not anymore, didn’t come or go. So after an action, `before` decides which of
 * them count. `stays` names files that Git tracked, and only stops tracking.
 */
export async function captureMoment(
  repo: Repository,
  maxFileSize: number,
  {
    also = [],
    stays = [],
    skip = [],
    before,
  }: { also?: readonly string[]; stays?: readonly string[]; skip?: readonly string[]; before?: Moment | undefined } = {},
): Promise<Moment> {
  const [status, refs, settings, inProgress, stashes, bisect, hidden, ignored, ignoredSince] = await Promise.all([
    repo.status(),
    readRefs(repo),
    readSettings(repo),
    repo.inProgress(),
    repo.stashes(),
    readBisectSnapshot(repo),
    repo.hidden(),
    before ? [] : readIgnored(repo),
    before ? repo.ignoredAmong(before.untracked) : [],
  ]);
  const { head, unstaged, conflicted } = status;
  const skippedPaths = new Set(skip);
  const wasIgnored = isInside(before?.ignored ?? []);
  const untracked = untrackedPaths(unstaged).filter((path) => !wasIgnored(path) && !skippedPaths.has(path));
  const [{ include: limited, skipped }, kept] = await Promise.all([
    splitBySize(
      repo,
      [...untracked, ...ignoredSince, ...also].filter((path) => !stays.includes(path) && !skippedPaths.has(path)),
      maxFileSize,
    ),
    // These were in restore points before, whatever their size is.
    splitBySize(repo, stays, Infinity),
  ]);
  const include = [...limited, ...kept.include];
  const hasEdits = conflicted.length > 0 || unstaged.some((file) => file.kind !== 'untracked');

  // Capture indexTree and editedTree using a single temporary index copy instead of two.
  const { indexTree, editedTree } = await writeTrees(repo, {
    captureIndex: conflicted.length === 0,
    hasEdits,
    untracked: include,
  });
  return {
    headRef: head.branch === null ? null : `refs/heads/${head.branch}`,
    headOid: head.oid,
    refs,
    settings,
    inProgress,
    stashes: stashes.map(({ oid, message }) => ({ oid, message })),
    bisect,
    indexTree,
    // With no edits, the files on disk are what the index says.
    worktreeTree: editedTree ?? indexTree!,
    skipped,
    untracked: include,
    ignored,
    hidden,
  };
}

async function readIgnored(repo: Repository): Promise<string[]> {
  const { stdout } = await repo.read(['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all', '--no-renames']);
  return stdout.split('\0').flatMap((entry) => (entry.startsWith('!! ') ? [entry.slice(3)] : []));
}

/** Tells whether a path is one of these files, or in one of these folders. */
function isInside(entries: readonly string[]): (path: string) => boolean {
  const known = new Set(entries);
  return (path) => {
    if (known.has(path)) return true;
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      if (known.has(path.slice(0, end + 1))) return true;
    }
    return false;
  };
}

async function readRefs(repo: Repository): Promise<Map<string, string>> {
  const { stdout } = await repo.read([
    'for-each-ref',
    '--format=%(objectname) %(refname) %(symref)',
    'refs/heads',
    'refs/tags',
    'refs/notes',
  ]);
  const refs = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const [oid, name, symref] = line.split(' ');
    if (oid && name && !symref) refs.set(name, oid);
  }
  return refs;
}

async function readSettings(repo: Repository): Promise<BranchSetting[]> {
  const { stdout } = await repo.read(['config', '--local', '-z', '--get-regexp', '^branch\\.'], { okCodes: [0, 1] });
  const settings: BranchSetting[] = [];
  for (const entry of stdout.split('\0')) {
    const newline = entry.indexOf('\n');
    const key = newline === -1 ? entry : entry.slice(0, newline);
    const match = /^branch\.(.+)\.([^.]+)$/s.exec(key);
    if (match) settings.push([match[1]!, match[2]!, newline === -1 ? 'true' : entry.slice(newline + 1)]);
  }
  return settings;
}

/** Makes `git add` include files outside the folders of a sparse checkout, which it skips otherwise. */
export function outsideToo(repo: Repository): string[] {
  return repo.supports(2, 34) ? ['--sparse'] : [];
}

/** Writes the index tree and (when needed) the worktree tree using a single temporary index copy. */
async function writeTrees(
  repo: Repository,
  { captureIndex, hasEdits, untracked }: { captureIndex: boolean; hasEdits: boolean; untracked: readonly string[] },
): Promise<{ indexTree: string | null; editedTree: string | null }> {
  return withTemporaryIndex(repo, async (env) => {
    const indexTree = captureIndex ? (await runInternal(repo, ['write-tree'], { env })).stdout.trim() : null;
    if (!hasEdits && untracked.length === 0) return { indexTree, editedTree: null };
    if (hasEdits) await runInternal(repo, ['add', '--update', ...outsideToo(repo)], { env });
    if (untracked.length > 0) {
      const stdin = untracked.join('\0') + '\0';
      await runInternal(repo, ['update-index', '--add', '-z', '--stdin'], { env, stdin });
    }
    const editedTree = (await runInternal(repo, ['write-tree'], { env })).stdout.trim();
    return { indexTree, editedTree };
  });
}

export function untrackedPaths(unstaged: readonly FileChange[]): string[] {
  return unstaged.filter((file) => file.kind === 'untracked').map((file) => file.path);
}

/** Splits untracked files by whether a restore point includes them. */
export async function splitBySize(
  repo: Repository,
  paths: readonly string[],
  maxFileSize: number,
): Promise<{ include: string[]; skipped: string[] }> {
  const include: string[] = [];
  const skipped: string[] = [];
  await mapLimit(paths, 32, async (path) => {
    // A trailing slash marks a nested repository, which can’t be stored as files.
    if (path.endsWith('/')) return void skipped.push(path);
    const info = await lstat(join(repo.root, path)).catch(() => null);
    // A folder can have taken the place of a file.
    if (info && !info.isDirectory()) (info.size > maxFileSize ? skipped : include).push(path);
  });
  return { include: include.sort(), skipped: skipped.sort() };
}

/** Runs `action` on a private copy of the index, so the real one is never touched. */
export async function withTemporaryIndex<T>(
  repo: Repository,
  action: (env: Record<string, string>) => Promise<T>,
  options: { empty?: boolean } = {},
): Promise<T> {
  const original = join(repo.gitDir, 'index');
  const temporary = join(repo.gitDir, `gitplex-index-${randomUUID()}`);
  if (!options.empty) {
    const info = await stat(original).catch(() => null);
    if (info) {
      await copyFile(original, temporary);
      // Git rechecks files that changed at or after the time the index was written. A copy looks
      // newer than the original, which would hide a change made right after the last Git command.
      const time = Math.floor(info.mtimeMs / 1000) - 1;
      await utimes(temporary, time, time);
    }
  }
  try {
    return await action({ GIT_INDEX_FILE: temporary });
  } finally {
    await rm(temporary, { force: true });
    await rm(`${temporary}.lock`, { force: true });
  }
}
