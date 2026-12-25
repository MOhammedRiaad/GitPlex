import type { DeletedFile, DeletedFiles } from '../../shared/types';
import { LOG_FORMAT, parseLog } from './parsers';
import type { Repository } from './repository';
import { pathContaining } from './safePath';

/** Enough to find something from the last weeks. For older files there’s the search. */
const MAX_COMMITS = 200;
const MAX_FILES = 1000;
/** Git has to compare every commit with the one before it. */
const TIMEOUT = 120_000;
const FIELDS = 6;

/** Files that commits on the current branch deleted, newest first. Leaves out the ones that are back. */
export async function readDeletedFiles(repo: Repository, query: string): Promise<DeletedFiles> {
  if ((await repo.resolve('HEAD')) === null) return { files: [], more: false };
  const name = query.trim().replaceAll('\\', '/');
  const args = [
    'log',
    '-z',
    `--format=%x01${LOG_FORMAT}`,
    '--diff-filter=D',
    '--name-only',
    // A file that only moved isn’t gone. To see that, Git has to look at the other files in the commit too.
    '--find-renames',
    '--full-diff',
    `--max-count=${MAX_COMMITS + 1}`,
    'HEAD',
    '--',
    ...(name ? [pathContaining(name)] : []),
  ];
  const [log, tracked] = await Promise.all([repo.read(args, { timeoutMs: TIMEOUT }), repo.read(['ls-files', '-z'])]);
  const { commits, files } = parseDeletions(log.stdout);
  const present = new Set(tracked.stdout.split('\0'));
  const wanted = name.toLowerCase();
  const seen = new Set<string>();
  const gone = files.filter(({ path }) => {
    if (seen.has(path) || present.has(path) || !path.toLowerCase().includes(wanted)) return false;
    seen.add(path);
    return true;
  });
  return { files: gone.slice(0, MAX_FILES), more: commits > MAX_COMMITS || gone.length > MAX_FILES };
}

/** Each commit starts with a mark, and its files follow after a line break. */
export function parseDeletions(output: string): { commits: number; files: DeletedFile[] } {
  const fields = output.split('\0');
  const files: DeletedFile[] = [];
  let commits = 0;
  let current: Omit<DeletedFile, 'path'> | null = null;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    // eslint-disable-next-line no-control-regex
    if (/^\n?\u0001[0-9a-f]{40,64}$/.test(field)) {
      const [commit] = parseLog([field.replace(/^\n?./, ''), ...fields.slice(i + 1, i + FIELDS)].join('\0'));
      i += FIELDS - 1;
      commits++;
      const before = commit?.parents[0];
      current = commit && before ? { commit, before } : null;
    } else if (current && field !== '') {
      files.push({ path: field.replace(/^\n/, ''), ...current });
    }
  }
  return { commits, files };
}
