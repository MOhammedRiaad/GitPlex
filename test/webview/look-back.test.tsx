import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { CommitDetails, DeletedFile, DeletedFiles, RepoState, StashedFile } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { combinedMessage, goBackMessage } from '../../webview/src/lib/format';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

type Handlers = ConstructorParameters<typeof FakeHost>[0];
const asks: Handlers = { ...agreeable, plan: () => ({ ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true }) };
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noProblems = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations).toEqual([]);
};

describe('looking inside a stash', () => {
  const stashes: RepoState['stashes'] = [
    { oid: OID('5'), name: 'Half done', branch: 'main', date: 1_700_000_000 },
    { oid: OID('6'), name: null, branch: 'topic', date: 1_600_000_000 },
  ];
  const files: StashedFile[] = [
    { path: 'src/a.ts', kind: 'modified', commit: OID('5') },
    { path: 'src/new.ts', origPath: 'src/old.ts', kind: 'renamed', commit: OID('5') },
    { path: 'gone.ts', kind: 'deleted', commit: OID('5') },
    { path: 'extra.ts', kind: 'untracked', commit: OID('7') },
  ];
  const open = async (handlers: Handlers = {}) => {
    const host = new FakeHost({ ...asks, getState: () => ready({ stashes }), getStashedFiles: ({ stash }) => (stash === OID('5') ? files : []), ...handlers });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Show what’s in Half done' }));
    return { host, user };
  };

  it('shows the files, and opens each from the commit that has it', async () => {
    const { host, user } = await open();
    const list = within(await screen.findByRole('list', { name: 'Files in Half done' }));
    expect(list.getAllByRole('listitem')).toHaveLength(4);
    await noProblems();
    await user.click(list.getByRole('button', { name: /^New:\s?extra\.ts/ }));
    await user.click(list.getByRole('button', { name: /^Renamed:\s?new\.ts/ }));
    expect(host.sent('openDiff')).toEqual([
      { path: 'extra.ts', commit: OID('7') },
      { path: 'src/new.ts', commit: OID('5'), origPath: 'src/old.ts' },
    ]);
  });

  it('gets a single file, but not one that the stash deletes', async () => {
    const { host, user } = await open();
    await user.click(await screen.findByRole('button', { name: 'Get only extra.ts' }));
    expect(screen.queryByRole('button', { name: 'Get only gone.ts' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'takeStashed', stash: OID('5'), paths: ['extra.ts'] }]));
  });

  it('shows one stash at a time, and closes again', async () => {
    const { user } = await open();
    const first = button('Show what’s in Half done');
    expect(first).toHaveAttribute('aria-expanded', 'true');
    await user.click(button('Show what’s in Changes from topic'));
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(await screen.findByRole('list', { name: 'Files in Changes from topic' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Files in Half done' })).not.toBeInTheDocument();
    await user.click(button('Show what’s in Changes from topic'));
    expect(screen.queryByRole('list', { name: /^Files in/ })).not.toBeInTheDocument();
  });

  it('says what went wrong', async () => {
    await open({
      getStashedFiles: () => {
        throw new Error('It’s gone.');
      },
    });
    expect(await screen.findByText('It’s gone.')).toBeVisible();
  });

  it('brings one back on a new branch, once it has a name', async () => {
    const host = new FakeHost({
      ...asks,
      getState: () => ready({ stashes }),
      plan: ({ operation }) =>
        operation.type === 'branchFromStash' && operation.name === '' ? { ok: false, problem: 'Enter a name.' } : { ok: true, plan: plan({ confirmLabel: 'Go' }), needsConfirm: true },
    });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Bring back Half done on a new branch' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bring back a stash on a new branch' }));
    await waitFor(() => expect(host.sent('plan')).toHaveLength(1));
    expect(dialog.queryByText('Enter a name.')).not.toBeInTheDocument();
    await user.keyboard('later');
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'branchFromStash', stash: OID('5'), name: 'later' }]));
  });
});

describe('deleted files', () => {
  const gone = (path: string, subject = 'Tidy up'): DeletedFile => ({ path, before: OID('b'), commit: commit({ oid: OID('c'), subject }) });
  const open = async (answer: (query: string) => DeletedFiles | Promise<DeletedFiles>, state: Partial<RepoState> = {}) => {
    const host = new FakeHost({ ...asks, getState: () => ready(state), getRecovery: () => ({ entries: [], lost: [] }), getDeletedFiles: ({ query }) => answer(query) });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByText('Recover lost work'));
    expect(host.sent('getDeletedFiles')).toEqual([]);
    await user.click(screen.getByText('Files deleted in earlier commits'));
    return { host, user };
  };

  it('are listed, can be looked at, and come back from before they were deleted', async () => {
    const { host, user } = await open(() => ({ files: [gone('docs/a.md'), gone('b.md', '')], more: false }));
    const list = within(await screen.findByRole('list', { name: 'Deleted files' }));
    expect(list.getByText(/^docs, /)).toBeVisible();
    await noProblems();
    await user.click(list.getByRole('button', { name: /^b\.md/, description: /Deleted in “\(no message\)” by Ada/ }));
    expect(host.sent('openDiff')).toEqual([{ path: 'b.md', commit: OID('c') }]);
    await user.click(list.getByRole('button', { name: 'Bring back docs/a.md' }));
    await user.click(await screen.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'takeVersion', commit: OID('b'), paths: ['docs/a.md'] }]));
  });

  it('can be searched for by name', async () => {
    const { host, user } = await open((query) => ({ files: query === '' ? [gone('a.md')] : [], more: query === '' }));
    expect(await screen.findByText(/These are the most recent ones/)).toBeVisible();
    await user.type(screen.getByRole('searchbox', { name: 'Name of a deleted file or folder' }), '  old  {Enter}');
    expect(await screen.findByText('No deleted file has “old” in its name.')).toBeVisible();
    expect(host.sent('getDeletedFiles')).toEqual([{ query: '' }, { query: 'old' }]);
    expect(screen.queryByRole('list', { name: 'Deleted files' })).not.toBeInTheDocument();
  });

  it('load again when one is back, but not after every edit', async () => {
    const { host } = await open(() => ({ files: [], more: false }));
    expect(await screen.findByText(/No commit on this branch deleted a file/)).toBeVisible();
    host.update(ready({ unstaged: [{ path: 'x', kind: 'modified' }] }));
    host.update(ready({ staged: [{ path: 'a.md', kind: 'added' }] }));
    await waitFor(() => expect(host.sent('getDeletedFiles')).toHaveLength(2));
  });

  it('says when it can’t tell', async () => {
    await open(() => Promise.reject(new Error('That took too long.')));
    expect(await screen.findByText('That took too long.')).toBeVisible();
  });

  it('says that the newest are all back', async () => {
    await open(() => ({ files: [], more: true }));
    expect(await screen.findByText(/deleted most recently are all back/)).toBeVisible();
  });

  it('aren’t offered before the first commit', async () => {
    const host = new FakeHost({ ...asks, getState: () => ready({ head: { branch: 'main', oid: null, upstream: null, ahead: 0, behind: 0, upstreamGone: false } }), getRecovery: () => ({ entries: [], lost: [] }) });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByText('Recover lost work'));
    expect(screen.queryByText('Files deleted in earlier commits')).not.toBeInTheDocument();
  });
});

describe('rewriting and going back from the graph', () => {
  const line = [commit({ subject: 'Newest' }), commit({ oid: OID('b'), parents: [OID('c')], subject: '' }), commit({ oid: OID('c'), parents: [], subject: 'Oldest' })];
  const select = async (index: number, inHead = true) => {
    const details = (oid: string): CommitDetails => ({ ...line.find((item) => item.oid === oid)!, body: 'Because', files: [], published: false, inHead, signature: null });
    const host = new FakeHost({ ...asks, getState: () => ready(), getLog: () => ({ commits: line, hasMore: false }), getCommit: ({ oid }) => details(oid) });
    const user = show(<App view="graph" />, host);
    await user.click((await screen.findAllByRole('option')).filter((option) => option.closest('[role=listbox]'))[index]!);
    await user.click(await screen.findByText('More actions'));
    return { host, user };
  };

  it('combines everything from a commit on, starting with all the messages', async () => {
    const { host, user } = await select(2);
    await user.click(button('Combine from here to now'));
    const dialog = within(await screen.findByRole('dialog'));
    const message = dialog.getByRole('textbox', { name: 'Message' });
    expect(message).toHaveValue('Oldest\n\nBecause\n\n- (no message)\n- Newest');
    await user.clear(message);
    await user.type(message, 'One');
    await noProblems();
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'combineCommits', commit: OID('c'), message: 'One' }]));
  });

  it('goes back with a message that names the commit', async () => {
    const { host, user } = await select(2);
    await user.click(button('Go back to this version'));
    await user.click(await screen.findByRole('button', { name: 'Go' }));
    const message = `Go back to "Oldest"\n\nThis makes the files the same as in commit ${OID('c')}.`;
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'goBack', commit: OID('c'), message }]));
  });

  it('offers neither for the latest commit or one from another branch', async () => {
    await select(0);
    expect(screen.queryByRole('button', { name: /^(Combine from here|Go back to this)/ })).not.toBeInTheDocument();
  });

  it('writes messages without gaps', () => {
    expect(combinedMessage({ subject: 'A', body: '' }, null)).toBe('A');
    expect(combinedMessage({ subject: 'A', body: '' }, line.slice(1))).toBe('A\n\n- (no message)');
    expect(goBackMessage({ subject: '', oid: OID('c') })).toContain('Go back to "ccccccc"');
  });
});

describe('a copy without its older commits', () => {
  it('says so in the graph and the sidebar, and gets them', async () => {
    const host = new FakeHost({ ...asks, getState: () => ready({ shallow: true }), getLog: () => ({ commits: [commit()], hasMore: false }) });
    const user = show(<App view="graph" />, host);
    expect(await screen.findByText('This copy of the project only has the most recent commits.')).toBeVisible();
    await noProblems();
    await user.click(button('Get the full history'));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('checkbox', { name: 'Get the other branches too' }));
    await user.click(await dialog.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'getFullHistory', branches: false }]));
  });

  it('isn’t mentioned otherwise', async () => {
    const host = new FakeHost({ ...asks, getState: () => ready({ shallow: true }) });
    const user = show(<App view="sidebar" />, host);
    expect(await screen.findByText(/Older commits aren’t on your computer/)).toBeVisible();
    await user.click(button('Get the full history'));
    await waitFor(() => expect(host.sent('plan')).toEqual([{ operation: { type: 'getFullHistory', branches: true } }]));
    host.update(ready());
    expect(screen.queryByText(/Older commits aren’t on your computer/)).not.toBeInTheDocument();
  });
});
