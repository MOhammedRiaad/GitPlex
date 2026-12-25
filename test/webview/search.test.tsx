import { act, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { GraphTarget } from '../../src/shared/protocol';
import type { LogPage, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, OID } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const loaded = [
  commit({ oid: OID('a'), parents: [OID('b')], subject: 'Newest' }),
  commit({ oid: OID('b'), parents: [OID('c')], subject: 'Second' }),
];
const old = commit({ oid: OID('9'), parents: [], subject: 'Long ago' });
type Handlers = ConstructorParameters<typeof FakeHost>[0];

async function graph(handlers: Handlers = {}, state: Partial<RepoState> = {}) {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready(state),
    getLog: () => ({ commits: loaded, hasMore: true }),
    getCommit: ({ oid }) => ({
      ...[...loaded, old].find((item) => item.oid === oid)!,
      body: '',
      files: [{ path: 'src/app.ts', kind: 'modified' }],
      published: false,
      signature: null,
      inHead: true,
    }),
    searchHistory: () => ({ commits: [old], hasMore: false }),
    ...handlers,
  });
  const user = show(<App view="graph" />, host);
  await screen.findByRole('listbox', { name: 'Commits' });
  return { host, user, field: screen.getByRole('searchbox', { name: 'Find commits' }) };
}
const found = () => screen.findByRole('listbox', { name: 'Commits found' });
const selected = () => within(screen.getByRole('listbox')).findByRole('option', { selected: true });
const status = () => screen.getAllByRole('status')[0]!;

describe('searching the history', () => {
  it('finds text and files only when you press Enter, because that reads everything', async () => {
    const { host, user, field } = await graph();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'text');
    await user.type(field, 'secret');
    expect(status()).toHaveTextContent('Press Enter to search the whole history.');
    expect(host.sent('searchHistory')).toEqual([]);
    await user.keyboard('{Enter}');
    expect(within(await found()).getByText('Long ago')).toBeInTheDocument();
    expect(host.sent('searchHistory')).toEqual([{ kind: 'text', query: 'secret' }]);
    expect(status()).toHaveTextContent('1 commit for “secret”');

    await user.click(screen.getByText('Long ago'));
    expect(await screen.findByRole('complementary')).toHaveTextContent('Long ago');
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Back to the graph' }));
    expect(screen.getByRole('listbox', { name: 'Commits' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('offers older commits than the ones that are loaded', async () => {
    const { host, user, field } = await graph();
    await user.type(field, 'long');
    expect(status()).toHaveTextContent('0 matches');
    await user.click(screen.getByRole('button', { name: 'Search older commits too' }));
    await found();
    expect(host.sent('searchHistory')).toEqual([{ kind: 'message', query: 'long' }]);
    // Typing starts over.
    await user.type(field, 'x');
    expect(screen.getByRole('listbox', { name: 'Commits' })).toBeInTheDocument();
  });

  it('keeps the newest answer when an older search ends later', async () => {
    const answers: ((page: LogPage) => void)[] = [];
    const { user, field } = await graph({ searchHistory: () => new Promise((resolve) => void answers.push(resolve)) });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'file');
    await user.type(field, 'a{Enter}');
    expect(status()).toHaveTextContent('Searching…');
    await user.type(field, 'b{Enter}');
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1]!({ commits: [old], hasMore: true }));
    await act(async () => answers[0]!({ commits: [], hasMore: false }));
    expect(within(await found()).getByText('Long ago')).toBeInTheDocument();
    expect(status()).toHaveTextContent('The newest 1 commits for “ab”');
  });

  it('says when nothing was found, and why a search failed', async () => {
    let fail = false;
    const { user, field } = await graph({
      searchHistory: () => {
        if (fail) throw new Error('Git took too long.');
        return { commits: [], hasMore: false };
      },
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'file');
    await user.type(field, 'x{Enter}');
    await waitFor(() => expect(status()).toHaveTextContent('Nothing found for “x”.'));
    fail = true;
    await user.type(field, '{Enter}');
    await waitFor(() => expect(status()).toHaveTextContent('Git took too long.'));
  });

  it('shows the history of a file from a commit', async () => {
    const { host, user, field } = await graph();
    await user.click(screen.getByText('Second'));
    await user.click(await screen.findByRole('button', { name: 'Show history of app.ts' }));
    await found();
    expect(field).toHaveValue('src/app.ts');
    expect(host.sent('searchHistory')).toEqual([{ kind: 'file', query: 'src/app.ts' }]);
  });
});

describe('showing something asked for elsewhere', () => {
  const ask = (host: FakeHost, target: GraphTarget) => act(() => host.send({ kind: 'show', target }));

  it('selects a commit that’s loaded', async () => {
    const { host } = await graph();
    ask(host, { commit: OID('b') });
    expect(await selected()).toHaveTextContent('Second');
    expect(host.sent('searchHistory')).toEqual([]);
  });

  it('looks for an older one', async () => {
    const { host } = await graph();
    ask(host, { commit: old.oid });
    expect(await selected()).toHaveTextContent('Long ago');
    expect(status()).toHaveTextContent('1 commit for “9999999”');
  });

  it('waits for the history to load', async () => {
    let answer: (page: LogPage) => void = () => {};
    const host = new FakeHost({
      getState: () => ready(),
      getLog: () => new Promise((resolve) => (answer = resolve)),
      searchHistory: () => ({ commits: [old], hasMore: false }),
    });
    // Sent before anything is on screen.
    host.send({ kind: 'show', target: { file: 'src/app.ts' } });
    show(<App view="graph" />, host);
    await waitFor(() => expect(host.sent('getLog')).toHaveLength(1));
    expect(host.sent('searchHistory')).toEqual([]);
    await act(async () => answer({ commits: loaded, hasMore: false }));
    await found();
    expect(host.sent('searchHistory')).toEqual([{ kind: 'file', query: 'src/app.ts' }]);
  });
});

describe('starting to look for a broken commit', () => {
  it('starts from a commit that still worked', async () => {
    const { host, user } = await graph();
    await user.click(screen.getByText('Second'));
    await user.click(await screen.findByRole('button', { name: 'Find what broke after this' }));
    expect(host.executed()).toEqual([{ type: 'bisectStart', good: OID('b') }]);
    // Nothing can have broken after the current commit.
    await user.click(screen.getByText('Newest'));
    await screen.findByRole('button', { name: 'Take back commit' });
    expect(screen.queryByRole('button', { name: 'Find what broke after this' })).not.toBeInTheDocument();
  });
});
