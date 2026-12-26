import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Repository } from './repository';
import { SUBMODULE } from './trees';

/** What a plan to rename or mark a file depends on. */
export interface NamedFacts {
  /** The name as Git knows it. People often type it in other letters where the disk doesn’t care. */
  path: string;
  folder: boolean;
  /** Files with this name or in this folder that Git tracks. */
  tracked: { path: string; mode: string }[];
  /** A repository inside this one is part of it. */
  nested: boolean;
  /** Files in the folder that Git ignores. */
  ignored: string[];
  target: TargetFacts | null;
}

interface TargetFacts {
  /** Something else has the new name. */
  taken: boolean;
  /** The folder that doesn’t exist yet. */
  missing: string | null;
}

export async function readNamed(repo: Repository, path: string, to: string | null): Promise<NamedFacts> {
  const [index, setting] = await Promise.all([
    repo.read(['ls-files', '--stage', '-z']),
    repo.read(['config', '--type=bool', '--get', 'core.ignorecase'], { okCodes: [0, 1] }),
  ]);
  const entries = index.stdout.split('\0').flatMap((entry) => {
    const tab = entry.indexOf('\t');
    return tab === -1 ? [] : [{ mode: entry.slice(0, 6), path: entry.slice(tab + 1) }];
  });
  const name = findName(entries, path, setting.stdout.trim() === 'true');
  const tracked = entries.filter((entry) => entry.path === name || entry.path.startsWith(`${name}/`));
  const folder = tracked.length > 0 && !tracked.some((entry) => entry.path === name);
  return {
    path: name,
    folder,
    tracked,
    nested: tracked.some(({ mode }) => mode === SUBMODULE),
    ignored: folder && to !== null ? await ignoredIn(repo, name) : [],
    target: to === null ? null : await readTarget(repo, name, to, entries),
  };
}

export async function isRunnable(repo: Repository, path: string): Promise<boolean> {
  const named = await readNamed(repo, path, null);
  return named.tracked.some((file) => file.path === named.path && file.mode === '100755');
}

function findName(entries: readonly { path: string }[], path: string, ignoreCase: boolean): string {
  const has = (candidate: string) => candidate === path || candidate.startsWith(`${path}/`);
  if (!ignoreCase || entries.some((entry) => has(entry.path))) return path;
  const lower = path.toLowerCase();
  const match = entries.find((entry) => entry.path.toLowerCase() === lower || entry.path.toLowerCase().startsWith(`${lower}/`));
  return match ? match.path.slice(0, path.length) : path;
}

async function ignoredIn(repo: Repository, folder: string): Promise<string[]> {
  const args = ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', '--', folder];
  const { stdout } = await repo.read(args, { env: { GIT_LITERAL_PATHSPECS: '1' } });
  return stdout.split('\0').filter(Boolean);
}

async function readTarget(repo: Repository, from: string, to: string, entries: readonly { path: string }[]): Promise<TargetFacts> {
  const [old, existing, parent] = await Promise.all([from, to, dirname(to)].map((path) => lstat(join(repo.root, path), { bigint: true }).catch(() => null)));
  // Where upper and lower case don’t matter, the new name finds the same file.
  const same = Boolean(old && existing) && from.toLowerCase() === to.toLowerCase() && old!.ino === existing!.ino;
  return {
    taken: (Boolean(existing) && !same) || entries.some(({ path }) => path !== from && (path === to || (!same && path.startsWith(`${to}/`)))),
    missing: parent?.isDirectory() ? null : dirname(to),
  };
}
