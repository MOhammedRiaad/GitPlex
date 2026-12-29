import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileChange } from '../../shared/types';
import type { Repository } from './repository';
import { resolveContained } from './safePath';

/**
 * Git can remember how a conflict was solved, and fill it in the next time (“rerere”). It doesn’t say
 * afterwards which files it did that for, so this works it out.
 */

/** Larger files aren’t worth reading after every change. */
const MAX_SIZE = 10 * 1024 * 1024;
const MARKERS = /^<{7}(?: |\r?$)/m;

export interface Settled {
  path: string;
  /** The names Git keeps the solution under. */
  ids: string[];
  /**
   * The solution was recorded with Windows line endings. “git rerere forget” looks for it without them,
   * finds nothing and says so without failing.
   */
  windowsEndings: boolean;
}

const cacheFolder = (repo: Repository) => join(repo.commonDir, 'rr-cache');

/** The folders with a remembered solution. Links are left alone, wherever they lead. */
export async function rememberedIds(repo: Repository): Promise<Set<string>> {
  const folder = cacheFolder(repo);
  if (!(await lstat(folder).catch(() => null))?.isDirectory()) return new Set();
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const ids = await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory()) return null;
      const files = await readdir(join(folder, entry.name)).catch(() => []);
      return files.some((file) => file.startsWith('postimage')) ? entry.name : null;
    }),
  );
  return new Set(ids.filter((id) => id !== null));
}

/** Removes every remembered solution. A link is removed as a link, and what it leads to stays. */
export async function forgetAllSolutions(repo: Repository): Promise<void> {
  const folder = cacheFolder(repo);
  const info = await lstat(folder).catch(() => null);
  if (!info) return;
  if (!info.isDirectory()) throw new Error('The folder with the remembered solutions is a link, so GitPlex won’t delete anything in it.');
  // The folder itself stays, because Git takes it as the wish to remember.
  for (const name of await readdir(folder)) await rm(join(folder, name), { recursive: true, force: true });
}

/** Removes one solution by hand, for the case where Git can’t find it. */
export async function forgetSolutions(repo: Repository, ids: readonly string[]): Promise<void> {
  const known = await rememberedIds(repo);
  for (const id of ids.filter((candidate) => known.has(candidate))) {
    const folder = join(cacheFolder(repo), id);
    for (const name of await readdir(folder)) {
      if (name.startsWith('postimage')) await rm(join(folder, name), { force: true });
    }
  }
}

/** Whether a line is a marker of this kind, the way Git reads it. */
function marker(line: string, sign: '<' | '=' | '>' | '|'): boolean {
  return line.startsWith(sign.repeat(7)) && /^[ \r\n]/.test(line.slice(7) || '\n');
}

/**
 * The name Git gives a conflict: a hash of both versions of every conflicting place, in a fixed order, so that
 * it doesn’t matter which side is which.
 */
export function conflictId(merged: Buffer, algorithm: 'sha1' | 'sha256'): string | null {
  const hash = createHash(algorithm);
  let places = 0;
  let side: 'none' | 'one' | 'before' | 'two' = 'none';
  let one: string[] = [];
  let two: string[] = [];
  // Latin1 keeps every byte as it is.
  for (const line of merged.toString('latin1').split(/(?<=\n)/)) {
    if (marker(line, '<') && side === 'none') [side, one, two] = ['one', [], []];
    else if (marker(line, '|') && side === 'one') side = 'before';
    else if (marker(line, '=') && (side === 'one' || side === 'before')) side = 'two';
    else if (marker(line, '>') && side === 'two') {
      const both = [Buffer.from(one.join(''), 'latin1'), Buffer.from(two.join(''), 'latin1')].sort(Buffer.compare);
      for (const text of both) hash.update(text).update('\0');
      places++;
      side = 'none';
    } else if (side === 'one') one.push(line);
    else if (side === 'two') two.push(line);
  }
  return places > 0 ? hash.digest('hex') : null;
}

const known = new WeakMap<Repository, Map<string, string[]>>();

/** The IDs a conflict between these versions can have, without and with Windows line endings. */
async function conflictIds(repo: Repository, stages: readonly (string | null)[]): Promise<string[]> {
  const key = stages.join(':');
  const cache = known.get(repo) ?? new Map<string, string[]>();
  known.set(repo, cache);
  const found = cache.get(key);
  if (found) return found;
  const folder = join(repo.gitDir, `gitplex-rerere-${randomUUID()}`);
  try {
    await mkdir(folder);
    const files = await Promise.all(
      stages.map(async (oid, stage) => {
        const file = join(folder, String(stage));
        await writeFile(file, oid ? await repo.readBuffer(['cat-file', 'blob', oid], { maxBuffer: MAX_SIZE }) : '');
        return file;
      }),
    );
    const [base, ours, theirs] = files as [string, string, string];
    // The exit code counts the places that conflict.
    const okCodes = Array.from({ length: 128 }, (_, code) => code);
    const merged = await repo.readBuffer(['merge-file', '-p', ours, base, theirs], { okCodes, maxBuffer: MAX_SIZE });
    const algorithm = stages.some((oid) => oid?.length === 64) ? 'sha256' : 'sha1';
    const windows = Buffer.from(merged.toString('latin1').replace(/(?<!\r)\n/g, '\r\n'), 'latin1');
    const ids = [conflictId(merged, algorithm), conflictId(windows, algorithm)].filter((id) => id !== null);
    cache.set(key, ids);
    return ids;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Of the files with conflicts, those that Git filled in from memory and that nobody marked as resolved yet. */
export async function readSettled(repo: Repository, conflicted: readonly FileChange[]): Promise<Settled[]> {
  const candidates = conflicted.filter((file) => file.conflict === 'both-changed' || file.conflict === 'both-added');
  if (candidates.length === 0) return [];
  const remembered = await rememberedIds(repo);
  if (remembered.size === 0 || (await repo.setting('rerere.enabled', '--type=bool')) === 'false') return [];
  // Files that Git still waits for, and those it can’t help with.
  const { stdout } = await repo.read(['rerere', 'remaining']);
  const remaining = new Set(stdout.split('\n').filter(Boolean));
  const done: string[] = [];
  for (const { path } of candidates) {
    if (remaining.has(path)) continue;
    const file = await resolveContained(repo.root, path, { noFollowLeaf: true });
    const info = file.inside ? await lstat(file.path).catch(() => null) : null;
    if (!file.inside || !info?.isFile() || info.size > MAX_SIZE) continue;
    const content = await readFile(file.path);
    // Git doesn’t remember anything about files that aren’t text.
    if (content.includes(0) || MARKERS.test(content.toString('latin1'))) continue;
    done.push(path);
  }
  if (done.length === 0) return [];
  const index = await repo.read(['ls-files', '-u', '-z', '--', ...done], { env: { GIT_LITERAL_PATHSPECS: '1' } });
  const stages = new Map<string, (string | null)[]>();
  for (const entry of index.stdout.split('\0').filter(Boolean)) {
    const [, oid, stage, path] = /^\d+ ([0-9a-f]+) ([123])\t(.*)$/s.exec(entry) ?? [];
    if (!path) continue;
    const versions = stages.get(path) ?? [null, null, null];
    versions[Number(stage) - 1] = oid!;
    stages.set(path, versions);
  }
  const settled: Settled[] = [];
  for (const path of done) {
    const versions = stages.get(path);
    if (!versions?.[1] || !versions[2]) continue;
    const ids = await conflictIds(repo, versions);
    const matching = ids.filter((id) => remembered.has(id));
    if (matching.length > 0) settled.push({ path, ids: matching, windowsEndings: !remembered.has(ids[0]!) });
  }
  return settled;
}
