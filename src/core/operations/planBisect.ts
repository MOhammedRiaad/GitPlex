import type { BisectAnswer, OperationRequest } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import type { PlanContext } from './context';
import { accept, countCommits, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** Looking for the commit that broke something, which Git calls bisecting. */

/** What still works while the search has another commit checked out. */
const ALLOWED: readonly OperationRequest['type'][] = [
  'stage',
  'unstage',
  'discard',
  'stageLines',
  'unstageLines',
  'discardLines',
  'stash',
  'applyStash',
  'dropStash',
  'takeStashed',
  'restoreFiles',
  'resolve',
  'resolvePlaces',
  'forgetSolution',
  'continue',
  'skip',
  'abort',
  'fetch',
  'getFullHistory',
  'addWorktree',
  'removeWorktree',
  'addHook',
  'toggleHook',
  'startSigning',
  'stopSigning',
  'createTag',
  'pushAllTags',
  'deleteTag',
  'renameTag',
  'pushTag',
  'pushNotes',
  'addRemote',
  'editRemote',
  'removeRemote',
  'deleteRemoteBranch',
  'setIdentity',
  'setPreference',
  'bisectStart',
  'bisectMark',
  'bisectReset',
  'bisectRun',
];

export function blockedByBisect(request: OperationRequest, { state }: PlanContext): Planned | null {
  const staysHere = request.type === 'createBranch' && !request.checkout;
  if (!state.bisect || staysHere || ALLOWED.includes(request.type)) return null;
  return refuse('You’re looking for the commit that broke something.', 'Stop the search first.');
}

export function planBisectStart(request: { good: string }, { state, target, outgoing, gitVersion }: PlanContext): Planned {
  if (state.bisect) return refuse('A search is already going on.', 'Stop it before you start another one.');
  if (!state.head.oid) return refuse('There are no commits yet.');
  if (!request.good.trim()) return refuse('Enter a version that still worked.', 'A commit ID, a tag or a branch.');
  if (!target) return refuse(`There’s no commit, tag or branch named “${shorten(request.good)}”.`);
  if (target.oid === state.head.oid) {
    return refuse('That’s the version you have now.', 'Choose an older one that still worked.');
  }
  if (!target.inHead) {
    return refuse('That version isn’t part of the history of the current one.', 'Choose an older commit from the same branch.');
  }
  const { total } = outgoing;
  if (total === 1 && !versionAtLeast(gitVersion, 2, 30)) {
    // Older versions print the answer and end the search at once, so there would be nothing to show.
    return refuse(
      `It was “${shorten(outgoing.items[0]!.subject)}”, the only commit since that version.`,
      'Select it in the graph to see what it changed.',
    );
  }
  const checks = Math.max(1, Math.ceil(Math.log2(total)));
  const changed = state.staged.length + state.unstaged.length > 0;
  return accept({
    title: 'Find the commit that broke something',
    summary:
      total === 1
        ? `Only one commit came after “${shorten(target.subject)}”, so that has to be the one.`
        : `It worked at “${shorten(target.subject)}” and is broken now. One of ${countCommits(total)} caused that. Git takes you to one in the middle, you try it out and say whether it works, and after about ${checks} ${checks === 1 ? 'check' : 'checks'} you know which one it was.`,
    steps: [
      step(
        ['bisect', 'start', state.head.oid, target.oid],
        'Remembers the broken and the working version, and checks out a commit between them.',
      ),
    ],
    risk: changed ? 'caution' : 'safe',
    warnings: changed
      ? ['You have uncommitted changes. They come along and can affect what you see, so stash them first if you can.']
      : [],
    ...(total > 1 ? { commits: { heading: 'Commits that could be the cause', ...outgoing } } : {}),
    undo: UNDO_YES,
    confirmLabel: 'Start the search',
    label: 'Start looking for a broken commit',
    doneMessage: total === 1 ? 'Found it.' : 'Try out this version, then say whether it works.',
    state,
  });
}

const ANSWERS: Record<BisectAnswer, { label: string; done: string; explanation: string }> = {
  good: { label: 'works', done: 'Noted that this version works.', explanation: 'Says that the problem came later.' },
  bad: { label: 'is broken', done: 'Noted that this version is broken.', explanation: 'Says that the problem was already there.' },
  skip: { label: 'can’t be tested', done: 'Skipped this version.', explanation: 'Moves on to another commit nearby.' },
};

export function planBisectMark(request: { answer: BisectAnswer }, { state }: PlanContext): Planned {
  const { bisect } = state;
  if (!bisect?.current) return refuse('No search is going on.');
  if (bisect.result) return refuse('The search is finished.', 'Stop it to go back to where you were.');
  const { current, bad, good, skipped, terms } = bisect;
  if (current.oid === bad || good.includes(current.oid) || skipped.includes(current.oid)) {
    return refuse(
      'You already answered for this version.',
      'If Git couldn’t go to the next one, undo your answer, stash your changes and answer again.',
    );
  }
  const { label, done, explanation } = ANSWERS[request.answer];
  const title = `“${shorten(current.subject)}” ${label}`;
  return accept({
    title,
    summary: 'Tells Git about this version, which then checks out the next one to try.',
    steps: [step(['bisect', request.answer === 'skip' ? 'skip' : terms[request.answer]], explanation)],
    // Git reports this way that only skipped commits are left.
    okCodes: [0, 2],
    risk: 'routine',
    undo: UNDO_YES,
    confirmLabel: 'Continue',
    label: title,
    doneMessage: done,
    state,
  });
}

export function planBisectRun(request: { command: string }, { state }: PlanContext): Planned {
  const { bisect } = state;
  const command = request.command.trim();
  if (!bisect) return refuse('No search is going on.');
  if (bisect.result) return refuse('The search is finished.', 'Stop it to go back to where you were.');
  if (!bisect.bad || bisect.good.length === 0) return refuse('Git needs one version that worked and one that’s broken.', 'Say that about one of each first.');
  if (!command) return refuse('Enter a command that fails when the problem is there.', 'Many projects have one that runs their tests, such as npm test.');
  if (/[\r\n\0]/.test(command)) return refuse('Enter the command on one line.', 'Put && between commands that run one after the other.');
  const changed = state.staged.length + state.unstaged.length > 0;
  const { checksLeft } = bisect;
  return accept({
    title: 'Let a command find it',
    summary: `Runs your command on ${checksLeft > 1 ? `about ${checksLeft} versions` : 'the version that’s left'}, one after the other. If it succeeds, that version works. If it fails, that version is broken. In the end you know which commit caused the problem.`,
    steps: [step(['bisect', 'run', 'sh', '-c', command], 'Runs the command, answers for you and checks out the next version, until it’s clear.')],
    check: command,
    risk: 'caution',
    warnings: [
      'This runs programs from older versions of your project on your computer. Only do it with a project you trust.',
      ...(changed ? ['You have uncommitted changes. They come along and can affect the result, so stash them first if you can.'] : []),
    ],
    undo: UNDO_YES,
    confirmLabel: 'Run it',
    label: 'Let a command look for a broken commit',
    doneMessage: 'Found it.',
    state,
  });
}

export function planBisectReset({ state }: PlanContext): Planned {
  const { bisect } = state;
  if (!bisect) return refuse('No search is going on.');
  const back = state.refs.some((ref) => ref.kind === 'local' && ref.name === bisect.start)
    ? bisect.start
    : bisect.start.slice(0, 7);
  return accept({
    title: 'Stop the search',
    summary: `Forgets your answers and goes back to “${back}”.`,
    steps: [step(['bisect', 'reset'], 'Ends the search and checks out what you had before it.')],
    risk: 'routine',
    undo: UNDO_YES,
    confirmLabel: 'Stop the search',
    label: 'Stop looking for a broken commit',
    doneMessage: `Back on ${back}.`,
    state,
  });
}
