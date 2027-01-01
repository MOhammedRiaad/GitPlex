import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { ViewState } from '../../src/shared/protocol';
import type { RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { ACTIONS } from '../../webview/src/lib/actions';
import { commit, local, OID, remote, repoState, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

async function open(state: Partial<RepoState> = {}, mode: 'beginner' | 'expert' = 'beginner', handlers: ConstructorParameters<typeof FakeHost>[0] = {}) {
  const host = new FakeHost({ ...agreeable, getState: () => ready(state, mode), ...handlers });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('button', { name: 'Find an action' });
  return { host, user };
}

const dialog = () => screen.getByRole('dialog', { name: 'What do you want to do?' });
const field = () => within(dialog()).getByRole('combobox');
const options = () => within(dialog()).queryAllByRole('option');
const chosen = () => within(dialog()).getByRole('option', { selected: true });
const opened = async (user: Awaited<ReturnType<typeof open>>['user']) => user.click(screen.getByRole('button', { name: 'Find an action' }));

describe('finding an action', () => {
  it('opens from the sidebar with the focus in the search field, grouped', async () => {
    const { user } = await open();
    await opened(user);
    expect(field()).toHaveFocus();
    for (const name of ['Daily work', 'Fix a mistake', 'Find something', 'Share', 'Set up']) {
      expect(within(dialog()).getByRole('group', { name })).toBeInTheDocument();
    }
    expect(within(dialog()).getByRole('status')).toHaveTextContent(`${options().length} actions`);
    expect(field()).toHaveAttribute('aria-activedescendant', chosen().id);
  });

  it('has no accessibility problems, empty, searching and with nothing found', async () => {
    const { user } = await open();
    await opened(user);
    for (const words of ['', 'rebase', 'zzzz']) {
      await user.clear(field());
      if (words) await user.type(field(), words);
      expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations, words).toEqual([]);
    }
  });

  it('moves with the arrows and stops at the ends', async () => {
    const { user } = await open();
    await opened(user);
    const first = chosen();
    await user.keyboard('{ArrowUp}');
    expect(chosen()).toBe(first);
    await user.keyboard('{ArrowDown}');
    expect(chosen()).toBe(options()[1]);
    expect(field()).toHaveAttribute('aria-activedescendant', options()[1]!.id);
    await user.keyboard('{ArrowDown>100}');
    expect(chosen()).toBe(options().at(-1));
  });

  it('counts what it found, and says when nothing matches', async () => {
    const { user } = await open();
    await opened(user);
    await user.type(field(), 'cherry-pick');
    expect(within(dialog()).getByRole('status')).toHaveTextContent(`${options().length} actions`);
    await user.type(field(), 'zzz');
    expect(within(dialog()).getByRole('status')).toHaveTextContent('No action matches “cherry-pickzzz”. Try other words.');
    expect(field()).not.toHaveAttribute('aria-activedescendant');
    await user.keyboard('{Enter}');
    expect(dialog()).toBeInTheDocument();
  });

  it('closes on Escape and gives the focus back', async () => {
    const { user } = await open();
    await opened(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find an action' })).toHaveFocus();
  });

  it('starts an action when Enter chooses it', async () => {
    const { host, user } = await open({ undo: { id: '1', label: 'x', time: 0 } });
    await opened(user);
    await user.type(field(), 'undo the last{Enter}');
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'undo' }]));
    expect(screen.queryByRole('dialog', { name: 'What do you want to do?' })).not.toBeInTheDocument();
  });

  it('shows why something can’t work, and doesn’t run it', async () => {
    const { host, user } = await open({ remotes: [] });
    await opened(user);
    await user.type(field(), 'fetch');
    const fetch = options()[0]!;
    expect(fetch).toHaveAttribute('aria-disabled', 'true');
    expect(fetch).toHaveTextContent('Not now: This project isn’t connected to a remote.');
    await user.keyboard('{Enter}');
    await user.click(fetch);
    expect(dialog()).toBeInTheDocument();
    expect(host.sent('plan')).toEqual([]);
  });

  it('labels an advanced action for beginners only', async () => {
    const { user } = await open();
    await opened(user);
    await user.type(field(), 'force push');
    expect(options()[0]).toHaveTextContent('Advanced action');
    cleanup();
    const expert = await open({}, 'expert');
    await opened(expert.user);
    await expert.user.type(field(), 'force push');
    expect(options()[0]).not.toHaveTextContent('Advanced action');
  });

  it('opens the graph and says what to do there, until that’s closed', async () => {
    const { host, user } = await open();
    await opened(user);
    await user.type(field(), 'cherry-pick a commit{Enter}');
    await waitFor(() => expect(host.sent('openGraph')).toEqual([{}]));
    expect(screen.getByRole('region', { name: 'Next step' })).toHaveTextContent('Select the commit, then choose “Copy to main”.');
    await user.click(within(screen.getByRole('region', { name: 'Next step' })).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'Next step' })).not.toBeInTheDocument();
  });

  it('moves to a part of the sidebar, and opens it', async () => {
    const { user } = await open({ refs: [local('main'), tag('v1')] });
    await opened(user);
    await user.type(field(), 'delete a tag{Enter}');
    const tags = screen.getByRole('region', { name: 'Tags' });
    await waitFor(() => expect(tags).toHaveFocus());
    expect(tags.querySelector('details')).toHaveProperty('open', true);
  });

  it('opens views with what the current branch is', async () => {
    const { host, user } = await open();
    await opened(user);
    await user.type(field(), 'compare branches{Enter}');
    await waitFor(() => expect(host.sent('openCompare')).toEqual([{ left: 'refs/heads/main', right: 'refs/remotes/origin/main' }]));
  });

  it('opens when the command asks, also before the sidebar shows', async () => {
    const host = new FakeHost({ getState: () => ready() });
    show(<App view="sidebar" />, host);
    host.send({ kind: 'findAction' });
    expect(await screen.findByRole('dialog', { name: 'What do you want to do?' })).toBeInTheDocument();
  });
});

// The instructions quote labels, so each one has to be found in the place it names.

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** “…” stands for a name, and a count may follow a label. */
const pattern = (quote: string) => new RegExp(`^${quote.split('…').map(escape).join('.+')}(?: ?\\d+)?$`);

function labels(): string[] {
  const names = new Set<string>();
  const add = (element: Element) => {
    const label = element.getAttribute('aria-label');
    const labelled = element.getAttribute('aria-labelledby');
    const text = label ?? (labelled ? document.getElementById(labelled)?.textContent : null) ?? element.textContent ?? '';
    names.add(text.replace(/\s+/g, ' ').trim());
  };
  document.querySelectorAll('button, summary, h1, h2, h3').forEach(add);
  document.querySelectorAll<HTMLInputElement>('input, select, textarea').forEach((input) => {
    if (input.getAttribute('aria-label')) names.add(input.getAttribute('aria-label')!);
    for (const element of input.labels ?? []) names.add(element.textContent!.replace(/\s+/g, ' ').trim());
  });
  return [...names];
}

const commits = [
  commit({ oid: OID('a'), parents: [OID('b')], subject: 'Newest' }),
  commit({ oid: OID('b'), parents: [OID('c')], subject: 'Middle' }),
  commit({ oid: OID('c'), parents: [], subject: 'First' }),
];
const graphRefs = [local('main'), remote('origin/main', { oid: OID('c') })];

async function graphLabels(mode: 'beginner' | 'expert', oid: string, inHead: boolean): Promise<string[]> {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ refs: graphRefs, staged: [{ path: 'a', kind: 'modified' }] }, mode),
    getLog: () => ({ commits, hasMore: false }),
    getCommit: () => ({
      ...commits.find((item) => item.oid === oid)!,
      body: '',
      files: [{ path: 'one.ts', kind: 'modified' }, { path: 'two.ts', kind: 'modified' }],
      published: false,
      signature: null,
      inHead,
    }),
  });
  const user = show(<App view="graph" />, host);
  await user.click(await screen.findByRole('option', { name: new RegExp(commits.find((item) => item.oid === oid)!.subject) }));
  await screen.findByText('More actions');
  const one = labels();
  // With several selected, the panel has its own buttons.
  await user.keyboard('{Control>}');
  await user.click(screen.getByRole('option', { name: new RegExp(commits.find((item) => item.oid !== oid)!.subject) }));
  await user.keyboard('{/Control}');
  await screen.findByRole('complementary', { name: 'Selected commits' });
  return [...one, ...labels()];
}

const sidebarState: Partial<RepoState> = {
  head: { ...repoState().head, ahead: 1 },
  refs: [
    local('main', { upstream: 'origin/main' }),
    local('feature', { upstream: 'origin/feature', behind: 2 }),
    remote('origin/main'),
    remote('origin/feature'),
    remote('origin/other'),
    tag('v1'),
  ],
  staged: [{ path: 'a.ts', kind: 'modified' }],
  conflicted: [{ path: 'c.ts', kind: 'conflicted', conflict: 'both-changed' }],
  remembered: ['c.ts'],
  unstaged: [
    { path: 'b.ts', kind: 'modified' },
    { path: 'new.txt', kind: 'untracked' },
  ],
  stashes: [{ oid: OID('d'), name: 'Half done', branch: 'main', date: 0 }],
  worktrees: [
    { path: '/project', name: 'project', branch: 'main', commit: OID('a'), main: true, current: true, locked: false, missing: false },
    { path: '/other', name: 'other', branch: 'side', commit: OID('a'), main: false, current: false, locked: false, missing: false },
  ],
};

async function sidebarLabels(state: Partial<RepoState>): Promise<string[]> {
  const { user } = await open(state, 'expert', { getStashedFiles: () => [{ path: 'x.ts', kind: 'modified', commit: OID('d') }] });
  const gathered = new Set(labels());
  const stash = screen.queryByRole('button', { name: /Show what’s in/ });
  if (stash) {
    await user.click(stash);
    await screen.findByRole('button', { name: /Get only/ });
  }
  const amend = screen.queryByRole('checkbox', { name: 'Amend the last commit' });
  if (amend) await user.click(amend);
  for (const name of labels()) gathered.add(name);
  return [...gathered];
}

const ok = <T,>(value: T) => ({ ok: true as const, value });
async function setupLabels(signing: boolean): Promise<string[]> {
  const ssh = { format: 'ssh' as const, key: '/id.pub', label: 'id' };
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready(),
    getSetup: () => ({
      identity: ok({ name: 'Ada', email: 'ada@example.com', own: false }),
      remotes: ok([{ name: 'origin', url: 'https://example.com/a.git', hasPassword: false, pushUrl: null }]),
      preferences: ok([{ name: 'pruneBranches' as const, enabled: false }]),
      memory: ok(1),
      speed: ok([{ name: 'fileWatcher' as const, enabled: false }]),
      space: ok({ history: 10, ignored: ['build/'] }),
      submodules: ok([
        { path: 'libs/a', url: 'https://example.com/a.git', status: 'missing' as const, branch: null, changes: 0 },
        { path: 'libs/b', url: 'https://example.com/b.git', status: 'different' as const, branch: null, changes: 0 },
      ]),
      folders: ok({ active: false, ownPatterns: false, chosen: [], available: ['app', 'docs'] }),
      largeFiles: ok({ version: '3.0.0', patterns: ['*.psd'], files: 0, placeholders: 0, uploads: 'ready' as const }),
      hooks: ok({ folder: '/h', shared: false, items: [{ name: 'pre-commit', enabled: true, lfs: false }] }),
      signing: ok({ enabled: signing, key: signing ? ssh.key : null, keys: [ssh], ssh: true }),
    }),
  });
  show(<App view="setup" />, host);
  await screen.findByRole('region', { name: 'Checks' });
  return labels();
}

async function compareLabels(): Promise<string[]> {
  const side = commits[0]!;
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ refs: [local('main'), local('feature', { oid: OID('b') })] }),
    getComparison: () => ({
      left: side,
      right: commits[1]!,
      related: true,
      from: OID('c'),
      onlyLeft: { items: [], total: 0 },
      onlyRight: { items: [commits[1]!], total: 1 },
      files: [],
    }),
  });
  show(<App view="compare" target={{ root: '/project', left: 'refs/heads/main', right: 'refs/heads/feature' }} />, host);
  await screen.findByRole('button', { name: /Copy commits to/ });
  return labels();
}

async function blameLabels(): Promise<string[]> {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready(),
    getBlame: () => ({
      status: 'lines',
      blocks: [{ commit: OID('b'), first: 1, lines: ['x'], original: { path: 'a.ts', first: 1 }, previous: null }],
      commits: { [OID('b')]: commits[1]! },
    }),
  });
  const user = show(<App view="blame" target={{ root: '/project', path: 'a.ts' }} />, host);
  await user.click(await screen.findByRole('button', { name: /Line 1/ }));
  return labels();
}

/** The names of the commands in the menus, which instructions quote for what’s outside the views. */
const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
  contributes: { commands: { title: string }[] };
};
const commandTitles = manifest.contributes.commands.map(({ title }) => title);

const PLACES = ['graph', 'setup', 'compare', 'editor', 'sidebar'] as const;

describe('the instructions', () => {
  it.each(PLACES)('quote labels that exist in the %s', async (place) => {
    const state = repoState(sidebarState);
    const collected: string[] = [];
    const collect = async (names: Promise<string[]>) => {
      collected.push(...(await names));
      document.body.innerHTML = '';
    };
    if (place === 'graph') {
      for (const mode of ['beginner', 'expert'] as const) {
        await collect(graphLabels(mode, OID('b'), true));
        await collect(graphLabels(mode, OID('a'), true));
        await collect(graphLabels(mode, OID('b'), false));
      }
    } else if (place === 'sidebar') {
      await collect(sidebarLabels(sidebarState));
      await collect(sidebarLabels({ ...sidebarState, staged: [] }));
    } else if (place === 'setup') {
      await collect(setupLabels(false));
      await collect(setupLabels(true));
    } else if (place === 'compare') await collect(compareLabels());
    else {
      await collect(blameLabels());
      collected.push(...commandTitles);
    }

    const stateFor = (id: string) => (id === 'commit' ? [state, repoState({ ...sidebarState, staged: [] })] : [state]);
    let checked = 0;
    for (const entry of ACTIONS) {
      for (const repo of stateFor(entry.id)) {
        const choice = entry.choose(repo, 'expert');
        if (choice.kind !== 'guide' || choice.place.view !== place) continue;
        for (const [, quote] of choice.instruction.matchAll(/“([^”]+)”/g)) {
          checked++;
          expect(collected.some((name) => pattern(quote!).test(name)), `${entry.id}: “${quote}”`).toBe(true);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('quotes the sections of the sidebar that they move to', async () => {
    await sidebarLabels(sidebarState);
    for (const entry of ACTIONS) {
      const choice = entry.choose(repoState(sidebarState), 'expert');
      if (choice.kind !== 'guide' || choice.place.view !== 'sidebar') continue;
      expect(document.querySelector(`.sidebar section[aria-label="${choice.place.section}"]`), entry.id).not.toBeNull();
    }
  });
});

describe('the view of a repository that isn’t one', () => {
  it('shows the start screen as before when asked for an action', async () => {
    const state: ViewState = { status: 'none', hasFolder: true };
    const host = new FakeHost({ getState: () => state });
    show(<App view="sidebar" />, host);
    await screen.findByRole('button', { name: 'Start tracking this folder' });
    host.send({ kind: 'findAction' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
