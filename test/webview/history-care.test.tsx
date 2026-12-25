import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, OperationRequest, Person } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { lineBetween } from '../../webview/src/lib/history';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

type Handlers = ConstructorParameters<typeof FakeHost>[0];
const asks: Handlers = { ...agreeable, plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true }) };
const noProblems = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations).toEqual([]);
};

const commits = [
  commit({ oid: OID('a'), parents: [OID('b')], subject: 'Newest' }),
  commit({ oid: OID('b'), parents: [OID('c'), OID('9')], subject: 'Merge side' }),
  commit({ oid: OID('9'), parents: [OID('c')], subject: 'Side' }),
  commit({ oid: OID('c'), parents: [OID('d')], subject: '' }),
];
const details = (oid: string): CommitDetails => ({
  ...commits.find((item) => item.oid === oid)!,
  body: '',
  files: [{ path: 'config/a.env', kind: 'added' }],
  published: false,
  inHead: true,
  signature: null,
});

async function graph(subject: string, handlers: Handlers = {}) {
  const host = new FakeHost({ ...asks, getState: () => ready(), getLog: () => ({ commits, hasMore: false }), getCommit: ({ oid }) => details(oid), ...handlers });
  const user = show(<App view="graph" />, host);
  await user.click(await screen.findByRole('option', { name: new RegExp(subject) }));
  await screen.findByRole('heading', { name: '1 file changed' });
  await user.click(screen.getByText('More actions'));
  return { host, user };
}

describe('the commits since then', () => {
  it('follow the first parents, and leave out what a merge brought in', () => {
    const names = (oid: string, merges: boolean, max = 10) => lineBetween(commits, OID('a'), oid, max, merges)?.map((item) => item.subject) ?? null;
    expect(names(OID('c'), true)).toEqual(['Newest', 'Merge side', '']);
    expect(names(OID('c'), false)).toBeNull();
    expect(names(OID('9'), true)).toBeNull();
    expect(names(OID('c'), true, 2)).toBeNull();
  });
});

describe('reverting several commits', () => {
  it('starts with everything since then, to leave some out', async () => {
    const { host, user } = await graph('no message');
    await user.click(screen.getByRole('button', { name: 'Revert from here to now' }));
    const dialog = within(await screen.findByRole('dialog'));
    const boxes = dialog.getAllByRole('checkbox');
    expect(boxes).toHaveLength(3);
    for (const box of boxes) expect(box).toBeChecked();
    expect(dialog.getByRole('checkbox', { name: /Merge side merge, Ada/ })).toBeChecked();
    await noProblems();
    await user.click(dialog.getByRole('checkbox', { name: /Merge side/ }));
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'revertCommits', commits: [OID('a'), OID('c')] }]));
  });

  it('doesn’t complain while nothing is ticked', async () => {
    const { user } = await graph('no message', {
      plan: ({ operation }) => (operation.type === 'revertCommits' && operation.commits.length === 0 ? { ok: false, problem: 'Choose the commits.' } : { ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true }),
    });
    await user.click(screen.getByRole('button', { name: 'Revert from here to now' }));
    await user.click(await screen.findByRole('button', { name: 'Choose none' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled());
    expect(screen.queryByText('Choose the commits.')).not.toBeInTheDocument();
  });

  it('isn’t offered for the latest commit, or for one that came in with a merge', async () => {
    const { user } = await graph('Newest');
    expect(screen.queryByRole('button', { name: 'Revert from here to now' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /^(?!Merge).*Side/ }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Side' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Revert from here to now' })).not.toBeInTheDocument();
  });
});

it('saves a commit as a zip file, and says when that fails', async () => {
  const { host, user } = await graph('Newest', {
    saveArchive: () => {
      throw new Error('The disk is full.');
    },
  });
  await user.click(screen.getByRole('button', { name: 'Save as a zip file' }));
  expect(host.sent('saveArchive')).toEqual([{ commit: OID('a') }]);
  expect(await screen.findByText('The disk is full.')).toBeVisible();
});

describe('removing a file from the history', () => {
  const danger: Handlers = { plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Remove from history', risk: 'danger' }), needsConfirm: true }) };

  it('starts from a file of a commit, with Cancel as the first choice', async () => {
    const { host, user } = await graph('Newest', danger);
    await user.click(screen.getByRole('button', { name: 'Remove a.env from the history' }));
    const dialog = within(await screen.findByRole('dialog'));
    const confirm = await dialog.findByRole('button', { name: 'Remove from history' });
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveAttribute('data-initial-focus'));
    expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();
    await noProblems();
    // Enter on the checkbox would send the form.
    dialog.getByRole('checkbox', { name: 'Ignore it from now on' }).focus();
    await user.keyboard('{Enter}');
    expect(host.executed()).toEqual([]);
    await user.keyboard(' ');
    await waitFor(() => expect(host.sent('plan').at(-1)).toEqual({ operation: { type: 'removeFromHistory', path: 'config/a.env', ignore: false } }), { timeout: 3000 });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'removeFromHistory', path: 'config/a.env', ignore: false }]));
  });

  it('asks for a name when it doesn’t know one, and looks only once you stop typing', async () => {
    const host = new FakeHost({
      ...asks,
      getState: () => ready(),
      plan: ({ operation }) =>
        operation.type === 'removeFromHistory' && operation.path === 'old.env'
          ? { ok: true, plan: plan({ confirmLabel: 'Remove from history', risk: 'danger' }), needsConfirm: true }
          : { ok: false, problem: 'Enter the name of a file or folder.' },
    });
    const user = show(<App view="sidebar" />, host);
    await screen.findByRole('button', { name: 'Commit graph' });
    host.send({ kind: 'openOperation', operation: { type: 'removeFromHistory', path: '', ignore: true } });
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove a file from the history' }));
    await waitFor(() => expect(host.sent('plan')).toHaveLength(1));
    expect(dialog.queryByText('Enter the name of a file or folder.')).not.toBeInTheDocument();
    await user.type(dialog.getByRole('textbox', { name: 'File or folder' }), 'old.env');
    const confirm = await dialog.findByRole('button', { name: 'Remove from history' }, { timeout: 3000 });
    expect(host.sent('plan')).toHaveLength(2);
    await user.keyboard('{Enter}');
    expect(host.executed()).toEqual([]);
    await user.click(confirm);
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'removeFromHistory', path: 'old.env', ignore: true }]));
  });
});

describe('a merge where one side wins', () => {
  const open = async (mode: 'beginner' | 'expert', operation: OperationRequest = { type: 'merge', source: 'topic', strategy: 'auto' }) => {
    const host = new FakeHost({ ...asks, getState: () => ready({}, mode) });
    const user = show(<App view="sidebar" />, host);
    await screen.findByRole('button', { name: 'Commit graph' });
    host.send({ kind: 'openOperation', operation });
    return { host, user, dialog: within(await screen.findByRole('dialog', { name: 'Merge a branch' })) };
  };

  it('can be chosen in expert mode, and goes when the way to merge has no use for it', async () => {
    const { host, user, dialog } = await open('expert');
    const lines = () => dialog.getByLabelText('If both changed the same lines');
    await user.selectOptions(lines(), 'theirs');
    await waitFor(() => expect(host.sent('plan').at(-1)?.operation).toEqual({ type: 'merge', source: 'topic', strategy: 'auto', prefer: 'theirs' }));
    await user.selectOptions(dialog.getByLabelText('How to combine'), 'squash');
    await waitFor(() => expect(host.sent('plan').at(-1)?.operation).toEqual({ type: 'merge', source: 'topic', strategy: 'squash', prefer: 'theirs' }));
    await user.selectOptions(dialog.getByLabelText('How to combine'), 'rebase');
    expect(dialog.queryByLabelText('If both changed the same lines')).not.toBeInTheDocument();
    await waitFor(() => expect(host.sent('plan').at(-1)?.operation).toEqual({ type: 'merge', source: 'topic', strategy: 'rebase' }));
    await user.selectOptions(dialog.getByLabelText('How to combine'), 'auto');
    expect(lines()).toHaveValue('ask');
    await user.selectOptions(lines(), 'ours');
    await user.selectOptions(lines(), 'ask');
    await waitFor(() => expect(host.sent('plan').at(-1)?.operation).toEqual({ type: 'merge', source: 'topic', strategy: 'auto' }));
  });

  it('isn’t there for beginners, because it leaves out work without asking', async () => {
    const { dialog } = await open('beginner');
    expect(dialog.queryByLabelText('If both changed the same lines')).not.toBeInTheDocument();
  });
});

describe('co-authors', () => {
  const people: Person[] = [{ name: 'Ada', email: 'ada@x.org' }, { name: 'Bo', email: 'bo@x.org' }];
  const open = async (handlers: Handlers = {}) => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ staged: [{ path: 'a', kind: 'modified' }] }), getPeople: () => people, ...handlers });
    const user = show(<App view="sidebar" />, host);
    await user.type(await screen.findByLabelText('Commit message'), 'Fix');
    expect(host.sent('getPeople')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Add a co-author' }));
    return { host, user };
  };
  const list = () => within(screen.getByRole('list', { name: 'Co-authors' }));

  it('are picked from people who made commits, and go with one commit only', async () => {
    const { host, user } = await open();
    const who = await screen.findByLabelText('Who worked on this with you?');
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    await noProblems();
    await user.selectOptions(who, 'Bo (bo@x.org)');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(list().getByText('Bo')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add a co-author' }));
    expect(await screen.findByRole('option', { name: 'Ada (ada@x.org)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Bo (bo@x.org)' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await noProblems();
    await user.click(screen.getByRole('button', { name: 'Commit' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'commit', message: 'Fix', amend: false, all: false, coAuthors: [people[1]] }]));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Co-authors' })).not.toBeInTheDocument());
  });

  it('can be someone else, and be left out again', async () => {
    const { host, user } = await open();
    await user.selectOptions(await screen.findByLabelText('Who worked on this with you?'), 'Someone else');
    await user.type(screen.getByLabelText('Name'), ' Zoë ');
    await user.type(screen.getByLabelText('Email'), 'nobody');
    expect(screen.getByText('That doesn’t look like an email address.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    await user.type(screen.getByLabelText('Email'), '@x.org{Enter}');
    expect(list().getByText('Zoë')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add a co-author' }));
    await user.selectOptions(await screen.findByLabelText('Who worked on this with you?'), 'Someone else');
    await user.type(screen.getByLabelText('Name'), 'Z');
    await user.type(screen.getByLabelText('Email'), 'nobody@X.org');
    expect(screen.getByText('This person is already in the list.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Leave out Zoë' }));
    await user.click(screen.getByRole('button', { name: 'Commit' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'commit', message: 'Fix', amend: false, all: false }]));
  });

  it('can be typed when nobody else made commits, or that isn’t known', async () => {
    const { user } = await open({ getPeople: () => Promise.reject(new Error('No.')) });
    expect(await screen.findByLabelText('Name')).toHaveFocus();
    expect(screen.queryByLabelText('Who worked on this with you?')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), 'Bo');
    await user.type(screen.getByLabelText('Email'), 'bo@x.org');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(list().getByText('Bo')).toBeVisible();
  });
});
