import type { Comparison } from '../../shared/types';
import type { Repository } from './repository';

/** Enough to get an idea. The graph has the rest. */
const MAX_COMMITS = 100;

/**
 * Compares two branches, tags or commits. Without `whole`, only what the right side changed since
 * the two went separate ways, which is also what a pull request shows.
 */
export async function readComparison(
  repo: Repository,
  { left, right, whole }: { left: string; right: string; whole: boolean },
): Promise<Comparison> {
  const [ours, theirs] = await Promise.all([left, right].map((name) => findVersion(repo, name)));
  const [a, b] = [ours!, theirs!];
  const base = await repo.mergeBase(a.oid, b.oid);
  const from = whole || base === null ? a.oid : base;
  const [onlyLeft, onlyRight, files] = await Promise.all([
    repo.commits([a.oid, `^${b.oid}`], MAX_COMMITS),
    repo.commits([b.oid, `^${a.oid}`], MAX_COMMITS),
    repo.changedBetween(from, b.oid),
  ]);
  return { left: a, right: b, related: base !== null, from, onlyLeft, onlyRight, files };
}

async function findVersion(repo: Repository, name: string) {
  const oid = await repo.resolve(name);
  const commit = oid && (await repo.find(oid));
  if (!commit) throw new Error(`“${name.replace(/^refs\/(heads|remotes|tags)\//, '')}” doesn’t exist anymore. Choose another one.`);
  return commit;
}

