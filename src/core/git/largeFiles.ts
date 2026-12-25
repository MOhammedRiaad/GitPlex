import { lstat, readFile } from 'node:fs/promises';
import type { Hooks, LargeFiles, LfsUploads } from '../../shared/types';
import { readHooks } from './hooks';
import type { Repository } from './repository';
import { mapLimit, resolveContained } from './safePath';

/** Git LFS keeps large files outside the history. It’s a separate program that not everyone has. */

/** GitHub warns about files over 50 MB, and refuses the ones over 100 MB. */
export const HUGE_FILE = 50 * 1024 * 1024;
const MAX_ATTR_BYTES = 5 * 1024 * 1024;

/** Reads which files LFS stores from a .gitattributes file. */
export function parseLfsPatterns(text: string): string[] {
  const patterns = new Map<string, boolean>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^\s"#][^\s]*))\s+(.+)$/.exec(line);
    if (!match) continue;
    const filter = match[3]!.split(/\s+/).findLast((attribute) => /^[-!]?filter(=|$)/.test(attribute));
    if (!filter) continue;
    const name = match[1]?.replace(/\\(.)/g, '$1') ?? match[2]!;
    // Git LFS writes spaces this way, and takes them back as plain ones.
    patterns.set(name.replaceAll('[[:space:]]', ' '), filter === 'filter=lfs');
  }
  return [...patterns].filter(([, stored]) => stored).map(([name]) => name);
}

/** Parses `git lfs ls-files`, which marks files that are only placeholders with a minus. */
export function countLfsFiles(output: string): { files: number; placeholders: number } {
  const marks = [...output.matchAll(/^[0-9a-f]{10,} ([*-]) /gm)].map((match) => match[1]);
  return { files: marks.length, placeholders: marks.filter((mark) => mark === '-').length };
}

async function readAttributes(repo: Repository): Promise<string> {
  const check = await resolveContained(repo.root, '.gitattributes', { noFollowLeaf: true });
  if (!check.inside) return '';
  const info = await lstat(check.path).catch(() => null);
  if (!info?.isFile() || info.size > MAX_ATTR_BYTES) return '';
  return readFile(check.path, 'utf8').catch(() => '');
}

export async function readLargeFiles(repo: Repository, existingHooks?: Promise<Hooks>): Promise<LargeFiles> {
  const [version, attributes, filter, hooks] = await Promise.all([
    repo.read(['lfs', 'version'], { okCodes: [0, 1] }),
    readAttributes(repo),
    repo.setting('filter.lfs.clean'),
    existingHooks ?? readHooks(repo),
  ]);
  const installed = version.code === 0 ? (/git-lfs\/(\d+(?:\.\d+)*)/.exec(version.stdout)?.[1] ?? 'unknown') : null;
  const patterns = parseLfsPatterns(attributes);
  const push = hooks.items.find((hook) => hook.name === 'pre-push');
  const uploads: LfsUploads = push && !push.lfs ? 'blocked' : push?.enabled && filter ? 'ready' : 'missing';
  const count =
    installed && patterns.length > 0
      ? countLfsFiles((await repo.read(['lfs', 'ls-files'], { okCodes: [0, 1, 2] })).stdout)
      : { files: 0, placeholders: 0 };
  return { version: installed, patterns, ...count, uploads };
}

/** Files that are too large for most servers, unless LFS stores them. */
export async function hugeFiles(repo: Repository, paths: readonly string[]): Promise<string[]> {
  const sizes = await mapLimit(paths, 32, async (path) => {
    const check = await resolveContained(repo.root, path, { noFollowLeaf: true });
    if (!check.inside) return 0;
    const info = await lstat(check.path).catch(() => null);
    return info?.isFile() ? info.size : 0;
  });
  const huge = paths.filter((_, index) => sizes[index]! > HUGE_FILE);
  if (huge.length === 0) return [];
  const { stdout } = await repo.read(['check-attr', '-z', '--stdin', 'filter'], {
    stdin: huge.map((path) => `${path}\0`).join(''),
  });
  // Path, attribute and value take turns.
  const values = stdout.split('\0');
  return huge.filter((_, index) => values[index * 3 + 2] !== 'lfs');
}
