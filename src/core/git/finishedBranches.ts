import type { FinishedBranch, FinishedBranches, Ref } from '../../shared/types';
import type { Repository } from './repository';
import { readWorktrees } from './worktrees';

/** Names for the branch that everything ends up on, for when the remote doesn’t say which one it is. */
const MAIN_NAMES = ['main', 'master', 'trunk', 'develop'];

/** Branches that look done: everything in them is on the main branch, or the remote deleted them. */
export async function readFinishedBranches(repo: Repository): Promise<FinishedBranches> {
  const [refs, { head }, worktrees] = await Promise.all([repo.refs(), repo.status(), readWorktrees(repo)]);
  const locals = refs.filter((ref) => ref.kind === 'local');
  const { name: main, tips } = await findMain(repo, refs, head.branch);
  const open = new Set([head.branch, main, ...worktrees.map((tree) => tree.branch)]);
  // Git takes a name that starts with a dash for an option.
  const others = locals.filter((ref) => !open.has(ref.name) && !ref.name.startsWith('-'));
  const [merged, details] = await Promise.all([
    Promise.all(tips.map(async (tip) => (await list(repo, '%(refname)', `--merged=${tip}`)).map(([name]) => name!))),
    list(repo, '%(refname)%00%(committerdate:unix)%00%(contents:subject)'),
  ]);
  const isMerged = new Set(merged.flat());
  const known = new Map(details.map(([name, date, subject]) => [name!, { date: Number(date), subject: subject ?? '' }]));
  const branches = others.flatMap((ref): FinishedBranch[] => {
    const reason = isMerged.has(ref.fullName) ? (tips.includes(ref.oid) ? 'same' : 'merged') : ref.upstreamGone ? 'gone' : null;
    const { date = 0, subject = '' } = known.get(ref.fullName) ?? {};
    return reason ? [{ name: ref.name, reason, date, subject }] : [];
  });
  return { main, branches, others: others.length - branches.length };
}

/** The branch that finished work goes to, and its latest commits here and on the remote. */
export async function findMain(repo: Repository, refs: readonly Ref[], current: string | null): Promise<{ name: string | null; tips: string[] }> {
  const locals = refs.filter((ref) => ref.kind === 'local');
  const remotes = await repo.remotes();
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  const chosen = remote === undefined ? null : await defaultBranch(repo, remote);
  const name =
    chosen ??
    MAIN_NAMES.find((candidate) => refs.some((ref) => ref.kind !== 'tag' && (ref.name === candidate || ref.name === `${remote}/${candidate}`))) ??
    current;
  if (name === null) return { name: null, tips: [] };
  const mine = locals.find((ref) => ref.name === name);
  const theirs = refs.find((ref) => ref.kind === 'remote' && ref.name === (mine?.upstream ?? `${remote}/${name}`));
  return { name, tips: [...new Set([mine, theirs].flatMap((ref) => (ref ? [ref.oid] : [])))] };
}

async function defaultBranch(repo: Repository, remote: string): Promise<string | null> {
  const prefix = `refs/remotes/${remote}/`;
  const { stdout, code } = await repo.read(['symbolic-ref', '--quiet', `${prefix}HEAD`], { okCodes: [0, 1, 128] });
  const target = stdout.trim();
  return code === 0 && target.startsWith(prefix) ? target.slice(prefix.length) : null;
}

async function list(repo: Repository, format: string, ...options: string[]): Promise<string[][]> {
  const { stdout } = await repo.read(['for-each-ref', `--format=${format}`, ...options, 'refs/heads']);
  return stdout.split('\n').filter(Boolean).map((line) => line.split('\0'));
}
