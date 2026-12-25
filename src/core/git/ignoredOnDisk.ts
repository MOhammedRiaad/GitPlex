import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repository } from './repository';
import { mapLimit } from './safePath';

/** Windows allows about 32,000 characters in a command. */
const MAX_ARGUMENTS = 20_000;

/** Ignored files on disk that would be lost if something was written at these paths. */
export async function ignoredOnDisk(repo: Repository, paths: readonly string[]): Promise<string[]> {
  const files: string[] = [];
  /** What has to make room first: a folder where a file goes, or a file where a folder goes. */
  const blocking = new Set<string>();
  await mapLimit([...new Set(paths)], 32, async (path) => {
    const parts = path.split('/');
    for (let length = 1; length <= parts.length; length++) {
      const part = parts.slice(0, length).join('/');
      const info = await lstat(join(repo.root, part)).catch(() => null);
      if (!info) return;
      if (!info.isDirectory()) return void (part === path ? files.push(part) : blocking.add(part));
    }
    blocking.add(path);
  });
  // Git may only ignore some of the files in a folder, and it deletes them with the folder all the same.
  // Unlike check-ignore, this also finds a file where Git still tracks a folder.
  const found: string[] = [];
  for (const batch of batches([...blocking])) {
    const { stdout } = await repo.read(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...batch], {
      env: { GIT_LITERAL_PATHSPECS: '1' },
    });
    found.push(...stdout.split('\0').filter(Boolean));
  }
  return [...(await repo.ignoredAmong(files)), ...found].sort();
}

function batches(paths: readonly string[]): string[][] {
  const result: string[][] = [];
  let size = Infinity;
  for (const path of paths) {
    if (size + path.length > MAX_ARGUMENTS) {
      result.push([]);
      size = 0;
    }
    result.at(-1)!.push(path);
    size += path.length + 3;
  }
  return result;
}
