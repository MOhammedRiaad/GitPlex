import { buildNotes, type NoteCommit } from '../../shared/releaseNotes';
import type { ReleaseNotes } from '../../shared/types';
import type { Repository } from './repository';
import { assertSafeRef } from './safePath';

/** More than anyone would read as a list. */
const MAX_COMMITS = 1000;

/** The newest version before a commit, by its full name, or null. A tag on the commit itself doesn’t count. */
export async function previousVersion(repo: Repository, commit: string): Promise<string | null> {
  assertSafeRef(commit);
  const { stdout } = await repo.read(['for-each-ref', '--format=%(refname:strip=2)', `--points-at=${commit}`, 'refs/tags']);
  const own = stdout.split('\n').filter(Boolean).map((name) => `--exclude=${name}`);
  const found = await repo.read(['describe', '--tags', '--abbrev=0', ...own, commit], { okCodes: [0, 128] });
  const name = found.stdout.trim();
  return found.code === 0 && name ? `refs/tags/${name}` : null;
}

/** What’s in `right` that `left` doesn’t have. Without `left`, since the version before. */
export async function readReleaseNotes(repo: Repository, { left, right }: { left: string | null; right: string }): Promise<ReleaseNotes> {
  const until = await repo.resolve(right);
  if (!until) throw new Error('This version doesn’t exist anymore. Choose another one.');
  const since = left ?? (await previousVersion(repo, until));
  const start = since === null ? null : await repo.resolve(since);
  if (since !== null && !start) throw new Error('This version doesn’t exist anymore. Choose another one.');
  // Fixes that were copied to the older version too aren’t new. Only works for two versions.
  const range = start ? ['--cherry-pick', '--right-only', `${start}...${until}`] : [until];
  const { stdout } = await repo.read(['log', '-z', '--no-merges', `--max-count=${MAX_COMMITS + 1}`, '--format=%H%x00%aN%x00%B', ...range, '--']);
  const fields = stdout.split('\0');
  const commits: NoteCommit[] = [];
  for (let i = 0; i + 2 < fields.length; i += 3) commits.push({ oid: fields[i]!, author: fields[i + 1]!, message: fields[i + 2]! });
  return { since, more: commits.length > MAX_COMMITS, ...buildNotes(commits.slice(0, MAX_COMMITS)) };
}
