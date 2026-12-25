import type { CommitSummary, OperationRequest, RepoState } from '../../shared/types';
import type { Repository } from '../git/repository';
import type { PlanContext } from './context';
import { accept, countCommits, leftBehind, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** What a plan needs to know about the commits that become one. */
export interface CombineFacts {
  /** All of them, also the ones that came in with a merge. */
  oids: ReadonlySet<string>;
  /** Everyone who made one. */
  authors: ReadonlySet<string>;
  /** Whether a remote branch has any of them. */
  published: boolean;
  /** Whether they change anything when taken together. */
  changesFiles: boolean;
}

export async function readCombining(repo: Repository, head: string, target: CommitSummary): Promise<CombineFacts> {
  const own = [head, ...target.parents.map((parent) => `^${parent}`)];
  const tree = async (commit: string) => (await repo.read(['rev-parse', `${commit}^{tree}`])).stdout.trim();
  const [log, notPublished, before, after] = await Promise.all([
    repo.read(['log', '-z', '--format=%H%x00%an', ...own, '--']),
    repo.read(['rev-list', '--count', ...own, '--not', '--remotes', '--']),
    // A merge or the first commit always has something to say.
    target.parents.length === 1 ? tree(target.parents[0]!) : null,
    tree(head),
  ]);
  const fields = log.stdout.split('\0');
  const oids = new Set(fields.filter((_, index) => index % 2 === 0).filter(Boolean));
  return {
    oids,
    authors: new Set(fields.filter((_, index) => index % 2 === 1)),
    published: Number(notPublished.stdout) < oids.size,
    changesFiles: before !== after,
  };
}

/** Turns a commit and everything newer into one commit. The files don’t change, so nothing can conflict. */
export function planCombine({ commit, message: text }: Extract<OperationRequest, { type: 'combineCommits' }>, context: PlanContext): Planned {
  const { state, target, outgoing, onMainLine, combining } = context;
  if (!state.head.oid || !target) return refuse('That commit wasn’t found.');
  if (!target.inHead || !combining) return refuse('That commit isn’t part of the current branch.', 'Switch to its branch first.');
  if (target.oid === state.head.oid) return refuse('That’s your latest commit, so there’s nothing to combine it with.', 'Choose an older one.');
  if (!onMainLine) return refuse('That commit came in with a merge.', 'Choose the merge itself, or a commit after it.');
  const blocked = blockedByChanges(state, 'which would end up in the combined commit');
  if (blocked) return blocked;
  if (!combining.changesFiles) {
    return refuse('These commits cancel each other out, so nothing would be left to commit.', 'To remove them, move the branch to the commit before them.');
  }
  const message = text.trim();
  if (!message) return refuse('Write a commit message first.');
  const count = countCommits(combining.oids.size);
  const others = [...combining.authors].filter((author) => author !== target.author);
  const subject = shorten(message.split('\n')[0]!);
  return accept({
    title: 'Combine commits',
    summary: `Turns ${count} into a single one with all their changes. Your files stay exactly as they are.`,
    steps: [
      step(['reset', '--quiet', '--soft', commit], 'Moves the branch back to the oldest of them, and leaves your files alone.'),
      step(['commit', '--amend', '--quiet', '--no-verify', '--message', message], 'Adds everything that came after to that commit, with the new message.'),
    ],
    risk: 'caution',
    warnings: [
      ...(combining.published
        ? ['Some of these commits are already on a remote. To replace them there, you’d have to force push, which affects everyone who has them.']
        : []),
      ...(others.length > 0
        ? [`The combined commit will say it’s from ${target.author}, although ${names(others)} made some of these too. You can mention that in the message.`]
        : []),
      ...leftBehind(state, combining.oids),
    ],
    commits: { heading: 'Commits to combine', ...outgoing },
    undo: UNDO_YES,
    returnTo: state.head.oid,
    confirmLabel: 'Combine commits',
    label: `Combine ${count} into “${subject}”`,
    doneMessage: `Combined ${count} into “${subject}”.`,
    state,
  });
}

/** For actions that commit what’s in the index, where staged changes would come along. */
export function blockedByChanges(state: RepoState, why: string): Planned | null {
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  if (state.staged.length > 0) return refuse(`You have staged changes, ${why}.`, 'Commit or unstage them first.');
  return null;
}

function names(authors: readonly string[]): string {
  if (authors.length > 3) return `${authors.length} others`;
  return authors.length === 1 ? authors[0]! : `${authors.slice(0, -1).join(', ')} and ${authors.at(-1)}`;
}
