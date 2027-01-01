import type { EditableCommits } from '../../shared/types';
import { LOG_FORMAT, parseLog } from './parsers';
import type { Repository } from './repository';

/** More would be hard to edit in a list. */
const MAX_COMMITS = 100;

/** The latest commits that can be built again, newest first, and why the list ends where it does. */
export async function readEditableCommits(repo: Repository): Promise<EditableCommits> {
  const head = await repo.resolve('HEAD');
  if (!head) return { commits: [], stop: null };
  // One more than fits, to know whether there are more.
  const [{ stdout }, cutOff] = await Promise.all([
    repo.read(['log', '-z', `--format=${LOG_FORMAT}`, '--first-parent', `--max-count=${MAX_COMMITS + 1}`, head, '--']),
    repo.cutOff(),
  ]);
  const found = parseLog(stdout);
  const commits = found.slice(0, MAX_COMMITS);
  for (const [index, commit] of commits.entries()) {
    // Git shows it as the first commit of the project, and building it again would cut the history off there.
    if (cutOff.has(commit.oid)) return { commits: commits.slice(0, index), stop: 'shallow' };
    // Git can’t build a merge again this way, so nothing behind one can change either.
    if (commit.parents.length > 1) return { commits: commits.slice(0, index), stop: 'merge', merge: commit.subject };
  }
  return { commits, stop: found.length > MAX_COMMITS ? 'limit' : null };
}
