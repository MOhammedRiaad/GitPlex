import { rename, rm } from 'node:fs/promises';
import type { Repository } from './repository';
import { assertSafeRef } from './safePath';

/** A name for the file and the folder in it, from a tag if the commit has one. */
export async function archiveName(repo: Repository, commit: string): Promise<string> {
  assertSafeRef(commit, 'commit');
  const { stdout } = await repo.read(['tag', '--points-at', commit, '--sort=-version:refname']);
  const version = stdout.split('\n')[0] || commit.slice(0, 7);
  return `${repo.name}-${version}`.replace(/[^\p{L}\p{N}._-]+/gu, '-');
}

/** Saves all files of a commit as a zip file, without the history. */
export async function saveArchive(repo: Repository, commit: string, name: string, target: string, signal?: AbortSignal): Promise<void> {
  assertSafeRef(commit, 'commit');
  // A file that’s only half there would look like a finished one.
  const part = `${target}.part`;
  try {
    await repo.run(['archive', '--format=zip', `--prefix=${name}/`, `--output=${part}`, commit], { signal });
    await rename(part, target);
  } finally {
    await rm(part, { force: true });
  }
}
