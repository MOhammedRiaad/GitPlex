import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { OperationRequest, OperationType, PlanResult } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { hasForm } from '../../webview/src/lib/operations';
import { commit, OID } from '../helpers/state';
import { FakeHost, plan, ready, show } from './fakeHost';

const oid = OID('a');
const paths = ['a b.txt'];
const stash = OID('5');

/** One of every action. A new one without an entry here doesn’t compile. */
const EVERY: { [T in OperationType]: Extract<OperationRequest, { type: T }> } = {
  stage: { type: 'stage', paths },
  unstage: { type: 'unstage', paths },
  discard: { type: 'discard', paths },
  commit: { type: 'commit', message: 'x', amend: false, all: false },
  uncommit: { type: 'uncommit' },
  createBranch: { type: 'createBranch', name: 'topic', startPoint: oid, checkout: true },
  switchBranch: { type: 'switchBranch', branch: 'topic' },
  trackBranch: { type: 'trackBranch', remoteBranch: 'origin/topic' },
  checkoutCommit: { type: 'checkoutCommit', commit: oid },
  renameBranch: { type: 'renameBranch', from: 'topic', to: 'topic' },
  deleteBranch: { type: 'deleteBranch', branch: 'topic', force: false },
  deleteBranches: { type: 'deleteBranches', branches: [] },
  updateBranch: { type: 'updateBranch', branch: 'topic' },
  updateFork: { type: 'updateFork', from: 'upstream', branch: 'main', push: true },
  setUpstream: { type: 'setUpstream', branch: 'topic', upstream: null },
  merge: { type: 'merge', source: 'topic', strategy: 'auto' },
  moveBranch: { type: 'moveBranch', commit: oid, keep: 'uncommitted' },
  revert: { type: 'revert', commit: oid },
  revertCommits: { type: 'revertCommits', commits: [oid] },
  removeFromHistory: { type: 'removeFromHistory', path: '', ignore: true },
  goBack: { type: 'goBack', commit: oid, message: 'Go back' },
  cherryPick: { type: 'cherryPick', commit: oid },
  pickFiles: { type: 'pickFiles', commit: oid, paths, reverse: false, as: 'commit', message: 'x' },
  copyCommits: { type: 'copyCommits', commits: [] },
  changeAuthor: { type: 'changeAuthor', commit: oid, name: '', email: '', newer: false },
  rebase: { type: 'rebase', base: null, items: [{ commit: oid, action: 'reword', message: 'Better' }] },
  splitCommit: { type: 'splitCommit', commit: oid, paths: [], first: 'One', second: 'Two' },
  combineCommits: { type: 'combineCommits', commit: oid, message: 'Both' },
  addToCommit: { type: 'addToCommit', commit: '' },
  spreadChanges: { type: 'spreadChanges', pushed: false },
  moveCommits: { type: 'moveCommits', commit: '', name: '' },
  applyPatch: { type: 'applyPatch', file: '/tmp/a.patch', as: 'commits' },
  ignore: { type: 'ignore', path: 'logs/a.log', pattern: '/logs/a.log', shared: true },
  skipInBlame: { type: 'skipInBlame', commit: oid },
  fixLineEndings: { type: 'fixLineEndings' },
  renameFile: { type: 'renameFile', path: 'a', to: 'a' },
  setRunnable: { type: 'setRunnable', path: 'a', runnable: true },
  keepToYourself: { type: 'keepToYourself', path: 'a', keep: true },
  takeVersion: { type: 'takeVersion', commit: oid, paths },
  stash: { type: 'stash', message: '', untracked: true },
  applyStash: { type: 'applyStash', stash, keep: false },
  dropStash: { type: 'dropStash', stash },
  takeStashed: { type: 'takeStashed', stash, paths },
  branchFromStash: { type: 'branchFromStash', stash, name: '' },
  stageLines: { type: 'stageLines', path: 'a', diff: 'd', lines: [0] },
  unstageLines: { type: 'unstageLines', path: 'a', diff: 'd', lines: [0] },
  discardLines: { type: 'discardLines', path: 'a', diff: 'd', lines: [0] },
  bisectStart: { type: 'bisectStart', good: '' },
  bisectMark: { type: 'bisectMark', answer: 'good' },
  bisectReset: { type: 'bisectReset' },
  bisectRun: { type: 'bisectRun', command: '' },
  addWorktree: { type: 'addWorktree', branch: '', create: true, folder: '' },
  removeWorktree: { type: 'removeWorktree', path: '/project-topic' },
  updateSubmodules: { type: 'updateSubmodules', paths: ['lib'], latest: false },
  addSubmodule: { type: 'addSubmodule', url: '', folder: '' },
  removeSubmodule: { type: 'removeSubmodule', path: 'lib' },
  showFolders: { type: 'showFolders', folders: ['src'] },
  showAllFolders: { type: 'showAllFolders' },
  trackLargeFiles: { type: 'trackLargeFiles', pattern: '' },
  untrackLargeFiles: { type: 'untrackLargeFiles', pattern: '*.psd' },
  downloadLargeFiles: { type: 'downloadLargeFiles' },
  addHook: { type: 'addHook', name: 'pre-commit', command: '' },
  toggleHook: { type: 'toggleHook', name: 'pre-commit', enabled: false },
  startSigning: { type: 'startSigning', format: 'ssh', key: 'key', everywhere: false },
  stopSigning: { type: 'stopSigning' },
  createTag: { type: 'createTag', name: '', commit: oid, message: '' },
  deleteTag: { type: 'deleteTag', tag: 'v1', onRemote: false },
  pushTag: { type: 'pushTag', tag: 'v1' },
  renameTag: { type: 'renameTag', tag: 'v1', to: 'v1', onRemote: false },
  pushAllTags: { type: 'pushAllTags' },
  addRemote: { type: 'addRemote', name: 'origin', url: '' },
  editRemote: { type: 'editRemote', remote: 'origin', name: 'origin', url: 'x' },
  removeRemote: { type: 'removeRemote', remote: 'origin' },
  deleteRemoteBranch: { type: 'deleteRemoteBranch', branch: 'origin/topic' },
  setIdentity: { type: 'setIdentity', name: 'Ada', email: 'ada@example.com', everywhere: false },
  setPreference: { type: 'setPreference', name: 'rememberConflicts', enabled: true },
  setNote: { type: 'setNote', commit: oid, text: 'x' },
  pushNotes: { type: 'pushNotes', remote: 'origin' },
  getNotes: { type: 'getNotes', remote: 'origin' },
  forgetSolution: { type: 'forgetSolution', path: 'a' },
  forgetAllSolutions: { type: 'forgetAllSolutions' },
  optimize: { type: 'optimize' },
  deleteIgnored: { type: 'deleteIgnored', paths },
  resolve: { type: 'resolve', paths, side: 'ours' },
  resolvePlaces: { type: 'resolvePlaces', path: 'a', conflict: 'c', choices: ['ours'] },
  restoreFiles: { type: 'restoreFiles', entry: 'e', paths },
  fetch: { type: 'fetch', prune: true },
  getFullHistory: { type: 'getFullHistory', branches: false },
  pull: { type: 'pull', strategy: 'merge' },
  getPullRequest: { type: 'getPullRequest', which: '' },
  push: { type: 'push', force: true },
  continue: { type: 'continue' },
  skip: { type: 'skip' },
  abort: { type: 'abort' },
  undo: { type: 'undo' },
  redo: { type: 'redo' },
};

/** A plan with every part a dialog can show. */
const full = plan({
  summary: 'Does the thing.',
  risk: 'caution',
  warnings: ['Watch out.', 'And again.'],
  commits: { heading: 'Commits', items: [commit()], total: 3 },
  files: { heading: 'Files', paths },
  groups: { heading: 'What goes where', items: [{ title: 'Add login', detail: '1 line', lines: ['+new'] }] },
  stacked: ['topic-2'],
  todo: ['pick 1234567'],
  patch: '+line\n-line',
  content: 'text',
  confirmLabel: 'Go',
});
const PROBLEM = 'That can’t be done here.';

async function open(operation: OperationRequest, answer: PlanResult) {
  const host = new FakeHost({
    getState: () => ready({ remotes: ['origin', 'upstream'] }, 'expert'),
    plan: () => answer,
    getOlderCommits: () => ({ commits: [commit()], suggested: oid, oldestLocal: oid }),
    getFinishedBranches: () => ({ main: 'main', others: 1, branches: [{ name: 'done', reason: 'merged', date: 1_700_000_000, subject: 'x' }] }),
    getIdentity: () => ({ name: 'Ada', email: 'ada@example.com', own: false }),
    getCommitDiff: () => ({ status: 'none' }),
  });
  show(<App view="sidebar" />, host);
  const opener = await screen.findByRole('button', { name: 'Find an action' });
  opener.focus();
  host.send({ kind: 'openOperation', operation });
  return { host, opener };
}

const problems = async () => (await axe.run(document.body, { rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } })).violations;

const types = Object.keys(EVERY) as OperationType[];

describe('the dialog of every action', () => {
  it.each(types)('%s has its warnings, the focus inside, and gives it back when closed', async (type) => {
    const { opener } = await open(EVERY[type], { ok: true, plan: full, needsConfirm: true });
    const dialog = await screen.findByRole('dialog');
    const go = within(dialog).getByRole('button', { name: /^(Go|Continue)$/ });
    await waitFor(() => expect(go).toBeEnabled());
    await waitFor(() => expect(within(dialog).getByText('And again.')).toBeInTheDocument());
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(dialog).toHaveAccessibleName();
    expect(await problems()).toEqual([]);
    // Escape makes a dialog send “cancel”.
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it.each(types)('%s says why it can’t be done', async (type) => {
    const operation = EVERY[type];
    await open(operation, { ok: false, problem: PROBLEM, suggestion: 'Try something else.' });
    if (hasForm(operation)) {
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeDisabled();
      await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    } else {
      expect(await screen.findByText(PROBLEM)).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
    expect(await problems()).toEqual([]);
    cleanup();
  });
});

describe('after agreeing', () => {
  it.each(['deleteBranch', 'merge', 'push'] as const)('%s gives the focus back once the work is done', async (type) => {
    const host = new FakeHost({
      getState: () => ready(),
      plan: () => ({ ok: true, plan: full, needsConfirm: true }),
      execute: () => ({ status: 'done', message: 'Done.', undoable: false }),
    });
    const user = show(<App view="sidebar" />, host);
    const opener = await screen.findByRole('button', { name: 'Find an action' });
    opener.focus();
    host.send({ kind: 'openOperation', operation: EVERY[type] });
    await user.click(await screen.findByRole('button', { name: 'Go' }));
    await screen.findByText('Done.');
    await waitFor(() => expect(opener).toHaveFocus());
    // Said once, in the one place that announces outcomes.
    expect(screen.getAllByText('Done.')).toHaveLength(1);
    expect(screen.getByText('Done.').closest('[role="status"], [role="alert"], [aria-live]')).not.toBeNull();
  });
});
