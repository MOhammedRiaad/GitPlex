import { identityProblem } from '../../shared/people';
import type { CommitSummary, OperationRequest } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import { MAX_REBASE, type PlanContext } from './context';
import { shellQuote } from './rebaseScript';
import { accept, countCommits, hasTrackedChanges, type Planned, PUBLISHED_WARNING, refuse, shorten, step, UNDO_YES } from './planning';
import { readStack, toRun, toShow, withBranches } from './stacked';

/** Corrects who a commit is from, for when Git had the wrong name or address. */
export function planChangeAuthor(request: Extract<OperationRequest, { type: 'changeAuthor' }>, context: PlanContext): Planned {
  const { state, target, range, rewritesPublished, gitVersion } = context;
  const [name, email] = [request.name.trim(), request.email.trim()];
  if (!state.head.oid || !target) return refuse('That commit wasn’t found.');
  if (!target.inHead) return refuse('That commit isn’t part of the current branch.', 'Switch to its branch first.');
  const problem = identityProblem(name, email);
  if (problem) return refuse(problem);
  if (range.length > MAX_REBASE) return refuse('That commit is too far back.');
  const isHead = target.oid === state.head.oid;
  if (!isHead && [target, ...range].some(({ parents }) => parents.length > 1)) {
    return refuse('There’s a merge between that commit and now, which Git can’t build again this way.', 'Choose a commit after the merge.');
  }
  const isWrong = (commit: CommitSummary) => commit.author !== name || commit.email !== email;
  const isSamePerson = (commit: CommitSummary) => commit.author === target.author && commit.email === target.email;
  if (!isWrong(target)) return refuse(`This commit is from ${name} <${email}> already.`);
  const wrong = [target, ...(request.newer ? range.filter(isSamePerson) : [])];
  if (!isHead && hasTrackedChanges(state)) return refuse('You have changes that aren’t committed.', 'Commit or stash them first.');

  const amend = (commit: CommitSummary) => [
    'commit',
    '--amend',
    // Without this, what’s staged would end up in the commit.
    '--only',
    '--no-edit',
    '--no-verify',
    '--allow-empty',
    ...(commit.subject === '' ? ['--allow-empty-message'] : []),
    `--author=${name} <${email}>`,
  ];
  const fixed = new Set(wrong.map((commit) => commit.oid));
  const subject = shorten(target.subject || '(no message)');
  const order = [target, ...range].map((commit) => commit.oid);
  // Amending only replaces the newest commit, and leaves other branches where they are.
  const stack = readStack(context, new Set(order), request.along && !isHead);
  const lines = withBranches(
    [target, ...range].flatMap((commit) => [
      { run: `pick ${commit.oid}`, show: `pick ${commit.oid.slice(0, 7)} ${commit.subject}`, commit: commit.oid },
      ...(fixed.has(commit.oid) ? [{ run: `exec ${command(amend(commit))}` }] : []),
    ]),
    stack.moving,
    order,
  );
  const count = countCommits(wrong.length);
  const effect = `Makes ${wrong.length === 1 ? `“${subject}” say it’s` : `${count} say they’re`} from ${name} <${email}>.`;
  return accept({
    title: 'Change the author',
    summary: `${effect} Messages, dates and files stay.${range.length > 0 ? ' Newer commits are built again on top.' : ''}`,
    ...(isHead
      ? { steps: [step(amend(target), 'Replaces your latest commit with one that has the other author.')] }
      : {
          steps: [
            step(
              [
                'rebase',
                '--interactive',
                // Newer versions keep commits without changes anyway.
                ...(versionAtLeast(gitVersion, 2, 26) ? [] : ['--keep-empty']),
                target.parents[0] ?? '--root',
              ],
              'Builds the commits again, following the instructions below.',
            ),
          ],
          todo: toShow(lines),
          stacked: stack.stacked,
          script: { todo: toRun(lines), messages: {} },
          // Nobody should end up in the middle of a rebase that they didn’t ask for.
          rollback: [['rebase', '--abort']],
          returnTo: state.head.oid,
        }),
    risk: 'caution',
    warnings: [
      ...(rewritesPublished ? [PUBLISHED_WARNING] : []),
      ...stack.warnings,
    ],
    commits: { heading: wrong.length === 1 ? 'Commit to change' : 'Commits to change', items: [...wrong].reverse().slice(0, 20), total: wrong.length },
    undo: UNDO_YES,
    confirmLabel: 'Change author',
    label: `Change the author of ${wrong.length === 1 ? `“${subject}”` : count}`,
    doneMessage: `Changed the author of ${count}.`,
    state,
  });
}

/** Git runs these lines with a shell on every system. */
function command(args: string[]): string {
  return ['git', ...args.map((arg) => (/^[\w-]+$/.test(arg) ? arg : shellQuote(arg)))].join(' ');
}
