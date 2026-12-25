import type { CommitSummary, FileChange, OlderCommits } from '../../shared/types';
import { patchArgs } from './patch';
import type { Repository } from './repository';
import { mapLimit } from './safePath';

/** More would be a long list to choose from. The graph reaches further back. */
const MAX_COMMITS = 50;
/** Looking through many files takes long, and they rarely belong to the same commit. */
const MAX_FILES = 20;
const MAX_RANGES = 50;
const MAX_BLAMED_LINES = 500;
const SUGGEST_TIMEOUT_MS = 5_000;
const SUGGEST_MAX_BUFFER = 4 * 1024 * 1024;

/** The commits that staged changes can be added to, newest first, and the one they most likely belong to. */
export async function readOlderCommits(repo: Repository): Promise<OlderCommits> {
  const { head, staged } = await repo.status();
  if (!head.oid) return { commits: [], suggested: null, oldestLocal: null };
  const { items } = await repo.commits(['--first-parent', head.oid], MAX_COMMITS);
  // Git can’t build a merge again, so nothing behind one can change.
  const merge = items.findIndex((commit) => commit.parents.length > 1);
  const commits = merge === -1 ? items : items.slice(0, Math.max(merge, 1));
  const [suggested, oldestLocal] = await Promise.all([suggest(repo, commits, staged), findOldestLocal(repo, commits)]);
  return { commits, suggested, oldestLocal };
}

/** Where the commits begin that nobody else has. */
async function findOldestLocal(repo: Repository, commits: readonly CommitSummary[]): Promise<string | null> {
  if (commits.length === 0) return null;
  if ((await repo.remotes()).length === 0) return commits[0]?.oid ?? null;
  const { items } = await repo.commits(['--first-parent', commits[0]!.oid, '--not', '--remotes'], MAX_COMMITS);
  const local = new Set(items.map((commit) => commit.oid));
  return commits.findLast((commit) => local.has(commit.oid))?.oid ?? null;
}

/**
 * The newest commit that touched the same lines. Changes go into an older one only with conflicts, and
 * into a newer one they don’t belong.
 */
async function suggest(repo: Repository, commits: readonly CommitSummary[], staged: readonly FileChange[]): Promise<string | null> {
  const files = staged.filter((file) => ['modified', 'deleted', 'renamed'].includes(file.kind) && !file.submodule);
  if (files.length === 0 || files.length > MAX_FILES) return null;
  const authors = await mapLimit(files, 4, (file) => lastAuthors(repo, file).catch(() => []));
  const touched = new Set(authors.flat());
  return commits.find((commit) => touched.has(commit.oid))?.oid ?? null;
}

/** The commits that last changed the lines that staged changes replace, or the ones next to them. */
async function lastAuthors(repo: Repository, file: FileChange): Promise<string[]> {
  const path = file.origPath ?? file.path;
  const env = { GIT_LITERAL_PATHSPECS: '1' };
  const paths = [...new Set([path, file.path])];
  const diff = await repo.read([...patchArgs('diff', '--cached', '--find-renames'), '--unified=1', '--', ...paths], {
    env,
    timeoutMs: SUGGEST_TIMEOUT_MS,
    maxBuffer: SUGGEST_MAX_BUFFER,
  });
  const ranges: { from: number; count: number }[] = [];
  let totalLines = 0;
  for (const match of diff.stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)) {
    const count = Number(match[2] ?? 1);
    if (count <= 0) continue;
    if (totalLines + count > MAX_BLAMED_LINES) break;
    ranges.push({ from: Number(match[1]), count });
    totalLines += count;
    if (ranges.length >= MAX_RANGES) break;
  }
  if (ranges.length === 0) return [];
  const lines = ranges.map(({ from, count }) => `-L${from},+${count}`);
  const { stdout, code } = await repo.read(['blame', '--porcelain', ...lines, 'HEAD', '--', path], {
    env,
    okCodes: [0, 128],
    timeoutMs: SUGGEST_TIMEOUT_MS,
    maxBuffer: SUGGEST_MAX_BUFFER,
  });
  return code === 0 ? [...stdout.matchAll(/^([0-9a-f]{40,64}) \d+ \d+/gm)].map((match) => match[1]!) : [];
}
