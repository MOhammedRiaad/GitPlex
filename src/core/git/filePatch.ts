import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileChange, FileDiff, LineSide } from '../../shared/types';
import { outsideToo, runInternal, withTemporaryIndex } from '../undo/moment';
import { changedLines, type FilePatch, parsePatch, PATCH_ARGS, toHunks } from './patch';
import type { Repository } from './repository';

/** More would be slow to show, and nobody chooses lines from that by hand. */
const MAX_BYTES = 1024 * 1024;
const MAX_CHANGED_LINES = 3000;

export type PatchResult = { ok: true; patch: FilePatch } | { ok: false; reason: string | null };

/** Reads the changes in one file. The reason is null when there are none. */
export async function readPatch(repo: Repository, file: FileChange | undefined, side: LineSide): Promise<PatchResult> {
  if (!file) return { ok: false, reason: null };
  if (file.submodule || file.path.endsWith('/')) {
    return { ok: false, reason: 'This is another repository inside yours, so it has no lines to choose.' };
  }
  const tooLarge: PatchResult = {
    ok: false,
    reason: 'There are too many changes in this file to choose lines. You can still stage the whole file.',
  };
  if (file.kind === 'untracked') {
    const info = await lstat(join(repo.root, file.path)).catch(() => null);
    if (info && info.size > MAX_BYTES) return tooLarge;
  }

  const output = await readDiff(repo, file, side);
  if (output.length > MAX_BYTES) return tooLarge;
  const patch = parsePatch(output);
  switch (patch) {
    case 'none':
      return { ok: false, reason: 'No lines changed in this file, only its name, its permissions or that it exists.' };
    case 'binary':
      return { ok: false, reason: 'This file isn’t text, so it has no lines to choose.' };
    case 'special':
      return { ok: false, reason: 'This is a link or changed into one, so it has no lines to choose.' };
    default:
      return changedLines(patch).length > MAX_CHANGED_LINES ? tooLarge : { ok: true, patch };
  }
}

export async function readFileDiff(repo: Repository, file: FileChange | undefined, side: LineSide): Promise<FileDiff> {
  const result = await readPatch(repo, file, side);
  if (result.ok) return { status: 'lines', id: result.patch.id, hunks: toHunks(result.patch) };
  return result.reason === null ? { status: 'none' } : { status: 'unsupported', reason: result.reason };
}

async function readDiff(repo: Repository, file: FileChange, side: LineSide): Promise<string> {
  const run = async (env: Record<string, string> = {}) => {
    const paths = file.kind === 'renamed' ? ['--find-renames', '--', file.origPath!, file.path] : ['--no-renames', '--', file.path];
    const args = [...PATCH_ARGS, ...(side === 'staged' ? ['--cached'] : []), ...paths];
    const { stdout } = await repo.runner.runBuffer(repo.root, args, {
      env: { GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', ...env },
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
