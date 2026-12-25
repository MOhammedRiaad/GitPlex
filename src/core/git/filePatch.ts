import { lstat } from 'node:fs/promises';
import type { FileChange, FileDiff, LineSide } from '../../shared/types';
import { outsideToo, runInternal, withTemporaryIndex } from '../undo/moment';
import { GitError } from './errors';
import { changedLines, type FilePatch, parsePatch, patchArgs, toHunks } from './patch';
import type { Repository } from './repository';
import { assertSafeRef, resolveContained } from './safePath';

/** More would be slow to show, and nobody chooses lines from that by hand. */
const MAX_BYTES = 1024 * 1024;
const MAX_CHANGED_LINES = 3000;

const SUBMODULE = 'This is another repository inside yours, so it has no lines to choose.';
const tooLarge = (instead: string): PatchResult => ({
  ok: false,
  reason: `There are too many changes in this file to choose lines. ${instead}`,
});

export type PatchResult = { ok: true; patch: FilePatch } | { ok: false; reason: string | null };

/** Reads the changes in one file. The reason is null when there are none. */
export async function readPatch(repo: Repository, file: FileChange | undefined, side: LineSide): Promise<PatchResult> {
  if (!file) return { ok: false, reason: null };
  if (file.submodule || file.path.endsWith('/')) {
    return { ok: false, reason: SUBMODULE };
  }
  const instead = 'You can still stage the whole file.';
  if (file.kind === 'untracked') {
    const check = await resolveContained(repo.root, file.path, { noFollowLeaf: true });
    if (!check.inside) return { ok: false, reason: 'This is a link, or a link or folder replaced it, so it has no lines to choose.' };
    const info = await lstat(check.path).catch(() => null);
    if (info && !info.isFile()) return { ok: false, reason: 'This is a link, or a link or folder replaced it, so it has no lines to choose.' };
    if (info && info.size > MAX_BYTES) return tooLarge(instead);
  }

  try {
    return toResult(await readDiff(repo, file, side), instead);
  } catch (error) {
    if (error instanceof GitError && error.kind === 'too-large') return tooLarge(instead);
    throw error;
  }
}

/** Reads what a commit changed in one file. Not for merges, which have more than one answer. */
export async function readCommitPatch(repo: Repository, commit: string, file: FileChange | undefined): Promise<PatchResult> {
  if (!file) return { ok: false, reason: null };
  assertSafeRef(commit, 'commit');
  const args = [...patchArgs('diff-tree', '--root', '--patch', '--no-commit-id'), ...pathArgs(file, [commit])];
  const instead = 'You can still choose the whole file.';
  try {
    const stdout = await repo.readBuffer(args, {
      env: { GIT_LITERAL_PATHSPECS: '1' },
      maxBuffer: MAX_BYTES + 8192,
    });
    return toResult(stdout.toString('latin1'), instead);
  } catch (error) {
    if (error instanceof GitError && error.kind === 'too-large') return tooLarge(instead);
    throw error;
  }
}

function toResult(output: string, instead: string): PatchResult {
  if (output.length > MAX_BYTES) return tooLarge(instead);
  const patch = parsePatch(output);
  switch (patch) {
    case 'none':
      return { ok: false, reason: 'No lines changed in this file, only its name, its permissions or that it exists.' };
    case 'binary':
      return { ok: false, reason: 'This file isn’t text, so it has no lines to choose.' };
    case 'submodule':
      return { ok: false, reason: SUBMODULE };
    case 'special':
      return { ok: false, reason: 'This is a link, or a link or folder replaced it, so it has no lines to choose.' };
    default:
      return changedLines(patch).length > MAX_CHANGED_LINES ? tooLarge(instead) : { ok: true, patch };
  }
}

export function toFileDiff(result: PatchResult): FileDiff {
  if (result.ok) return { status: 'lines', id: result.patch.id, hunks: toHunks(result.patch) };
  return result.reason === null ? { status: 'none' } : { status: 'unsupported', reason: result.reason };
}

/** A renamed file has to come with its old name, or it looks like a new one. */
function pathArgs(file: FileChange, commits: string[] = []): string[] {
  return file.kind === 'renamed'
    ? ['--find-renames', ...commits, '--', file.origPath!, file.path]
    : ['--no-renames', ...commits, '--', file.path];
}

async function readDiff(repo: Repository, file: FileChange, side: LineSide): Promise<string> {
  const run = async (env: Record<string, string> = {}) => {
    const args = [...patchArgs('diff'), ...(side === 'staged' ? ['--cached'] : []), ...pathArgs(file)];
    const stdout = await repo.readBuffer(args, {
      env: { GIT_LITERAL_PATHSPECS: '1', ...env },
      maxBuffer: MAX_BYTES + 8192,
    });
    return stdout.toString('latin1');
  };
  if (file.kind !== 'untracked') return run();
  // Git only compares files it knows, so announce this one in a private copy of the index.
  return withTemporaryIndex(repo, async (env) => {
    await runInternal(repo, ['add', '--intent-to-add', ...outsideToo(repo), '--', file.path], {
      env: { ...env, GIT_LITERAL_PATHSPECS: '1' },
    });
    return run(env);
  });
}
