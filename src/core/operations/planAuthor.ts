import type { CommitSummary, OperationRequest } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import { MAX_REBASE, type PlanContext } from './context';
import { shellQuote } from './rebaseScript';
import { accept, countCommits, hasTrackedChanges, leftBehind, type Planned, PUBLISHED_WARNING, refuse, shorten, step, UNDO_YES } from './planning';

/** Why Git wouldn’t take this name or address, or null. */
export function identityProblem(name: string, email: string): string | null {
  if (!name) return 'Enter a name.';
  if (!email) return 'Enter an email address.';
  // Git uses these to write down where the name ends, and drops them from it.
  // eslint-disable-next-line no-control-regex
  if (/^-|[<>\u0000-\u001f]/.test(name)) return 'Names can’t start with a dash, or contain < or >.';
  // Git removes these from the ends of a name, so nothing would be left.
  if (/^[\s.,:;"\\']+$/.test(name)) return 'A name needs at least one letter.';
  // eslint-disable-next-line no-control-regex
  if (/^-|[\u0000-\u001f]/.test(email) || !/^[^\s<>@]+@[^\s<>@]+$/.test(email)) return 'That doesn’t look like an email address.';
  return null;
}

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
          todo: [target, ...range].flatMap((commit) => [
            `pick ${commit.oid.slice(0, 7)} ${commit.subject}`,
            ...(fixed.has(commit.oid) ? [`exec ${command(amend(commit))}`] : []),
          ]),
          script: {
            todo: [target, ...range].flatMap((commit) => [
              `pick ${commit.oid}`,
              ...(fixed.has(commit.oid) ? [`exec ${command(amend(commit))}`] : []),
            ]),
            messages: {},
          },
          // Nobody should end up in the middle of a rebase that they didn’t ask for.
          rollback: [['rebase', '--abort']],
          returnTo: state.head.oid,
        }),
    risk: 'caution',
    warnings: [
      ...(rewritesPublished ? [PUBLISHED_WARNING] : []),
      ...leftBehind(state, new Set([target, ...range].map((commit) => commit.oid))),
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
