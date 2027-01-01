import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseMenuArgument } from '../../src/host/menu';
import type { MenuAction, ViewMenuAction } from '../../src/shared/menu';
import type { CommitSummary, Ref, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { menuFor } from '../helpers/menu';
import { commit, local, OID, remote, tag } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';
import { contextOf } from './vscodeContext';

// a is the latest commit of main, and d is on another branch.
const commits: CommitSummary[] = [
  commit({ oid: OID('a'), parents: [OID('b')], subject: 'Newest' }),
  commit({ oid: OID('d'), parents: [OID('b')], subject: 'Elsewhere' }),
  commit({ oid: OID('b'), parents: [OID('c')], subject: 'Middle' }),
  commit({ oid: OID('c'), parents: [], subject: 'Oldest' }),
];
const refs: Ref[] = [
  local('main', { isHead: true, upstream: 'origin/main' }),
  local('feature', { oid: OID('d'), upstream: 'origin/feature', behind: 2 }),
  local('taken', { oid: OID('b') }),
  tag('v1'),
  remote('origin/main'),
  remote('origin/feature', { oid: OID('d') }),
  remote('origin/only', { oid: OID('d') }),
];
const state: Partial<RepoState> = {
  refs,
  worktrees: [{ path: '/other', name: 'other', branch: 'taken', current: false } as RepoState['worktrees'][number]],
};

type View = 'graph' | 'sidebar';

interface Options {
  mode?: 'beginner' | 'expert';
  repo?: Partial<RepoState>;
  handlers?: object;
  list?: CommitSummary[];
}

async function open(view: View, { mode = 'expert', repo = {}, handlers = {}, list = commits }: Options = {}) {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ ...state, ...repo }, mode),
    getLog: () => ({ commits: list, hasMore: false }),
    getCommit: ({ oid }) => ({
      ...list.find((c) => c.oid === oid)!,
      body: 'Why it matters.\nAnd more.',
      files: [
        { path: 'one.ts', kind: 'modified' },
        { path: 'two.ts', kind: 'added' },
      ],
      published: false,
      signature: null,
      inHead: oid !== OID('d'),
    }),
    getWebsite: () => ({ available: true, name: 'GitHub', request: 'pull request' }),
    plan: () => ({ ok: true, plan: plan(), needsConfirm: false }),
    ...handlers,
  });
  const user = show(<App view={view} />, host);
  if (view === 'graph') await screen.findByRole('listbox');
  else await screen.findByRole('list', { name: 'Your branches' });
  // The website arrives after the rows.
  await waitFor(() => expect(anyContext().some((context) => context.includes('"gitplexWeb":true'))).toBe(true));
  return { host, user };
}

const anyContext = () => [...document.querySelectorAll('[data-vscode-context]')].map((element) => element.getAttribute('data-vscode-context')!);
const listbox = () => screen.getByRole('listbox');
const row = (subject: string) => within(listbox()).getByText(subject).closest<HTMLElement>('[role="option"]')!;
const label = (name: string) => within(listbox()).getByTitle(name);
const branchRow = (name: string, list = 'Your branches') =>
  within(screen.getByRole('list', { name: list, hidden: true })).getByText(name).closest<HTMLElement>('li')!;

/** Right-clicks, and chooses an entry: as VS Code would, through the check of the command. */
function choose(host: FakeHost, element: Element, action: MenuAction, view: View = 'graph') {
  fireEvent.contextMenu(element);
  const context = contextOf(element);
  expect(menuFor(context, `gitplex.${view}`), `the menu has ${action}`).toContain(action);
  // VS Code takes the focus for its menu.
  (document.activeElement as HTMLElement | null)?.blur();
  send(host, action, { ...context, webview: `gitplex.${view}` });
}

function send(host: FakeHost, action: MenuAction, argument: unknown) {
  const click = parseMenuArgument(action, argument)!;
  host.send({ kind: 'menu', action: action as ViewMenuAction, target: click.target });
}

const DOING = ['plan', 'execute', 'openCompare', 'openSearch', 'openWebsite', 'copyLink', 'openWorktree'];
const done = (host: FakeHost) => host.requests.filter(({ method }) => DOING.includes(method));
const planned = (host: FakeHost) => host.sent('plan').map(({ operation }) => operation);

/** Forms only plan once they’re open, and other actions end with “execute”. */
async function settle(host: FakeHost) {
  await waitFor(() => expect(done(host).length).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 250));
  return done(host);
}

describe('the menu of a commit', () => {
  const cases: [MenuAction, string, string | RegExp][] = [
    ['commit.newBranch', 'Middle', 'New branch here'],
    ['commit.cherryPick', 'Elsewhere', 'Copy to main'],
    ['commit.revert', 'Middle', 'Revert commit'],
    ['commit.uncommit', 'Newest', 'Take back commit'],
    ['commit.changeMessage', 'Middle', 'Change its message'],
    ['commit.changeMessage', 'Newest', 'Change its message'],
    ['commit.edit', 'Middle', /^Edit from here/],
    ['commit.split', 'Middle', 'Split this commit'],
    ['commit.combine', 'Middle', 'Combine from here to now'],
    ['commit.moveCommits', 'Middle', 'Move to a new branch'],
    ['commit.goBack', 'Middle', 'Go back to this version'],
    ['commit.moveBranch', 'Middle', 'Move main here'],
    ['commit.goToCommit', 'Middle', 'Go to commit'],
    ['commit.tag', 'Middle', 'Tag this commit'],
    ['commit.compare', 'Middle', 'Compare with main'],
    ['commit.search', 'Middle', 'Search its files'],
    ['commit.openWebsite', 'Middle', 'Open on GitHub'],
    ['commit.copyLink', 'Middle', 'Copy link'],
  ];

  it.each(cases)('does with %s on “%s” what its button does', async (action, subject, button) => {
    const first = await open('graph');
    await first.user.click(row(subject));
    await first.user.click(await screen.findByRole('button', { name: button, hidden: true }));
    const expected = await settle(first.host);
    cleanup();

    const { host } = await open('graph');
    choose(host, row(subject), action);
    expect(await settle(host)).toEqual(expected);
  });

  it('selects the commit first, and shows its details', async () => {
    await open('graph');
    fireEvent.contextMenu(row('Middle'));
    await waitFor(() => expect(row('Middle')).toHaveAttribute('aria-selected', 'true'));
    expect(await screen.findByRole('complementary', { name: 'Commit details' })).toBeInTheDocument();
  });

  it('opens at the selected commit from the keyboard, and not at all next to the commits', async () => {
    const { user } = await open('graph');
    const shown: { target: EventTarget | null; x: number; y: number }[] = [];
    // VS Code listens on the window, and leaves out what was prevented.
    const listen = (event: MouseEvent) => void (event.defaultPrevented || shown.push({ target: event.target, x: event.clientX, y: event.clientY }));
    window.addEventListener('contextmenu', listen);
    try {
      await user.click(row('Middle'));
      row('Middle').querySelector('.commit-subject')!.getBoundingClientRect = () => new DOMRect(40, 60, 100, 30);
      // Shift+F10 and the Menu key arrive at what has the focus, without a button.
      fireEvent.contextMenu(listbox(), { button: 0, clientX: 500, clientY: 400 });
      expect(shown).toEqual([{ target: row('Middle'), x: 40, y: 90 }]);
      fireEvent.contextMenu(listbox(), { button: 2, clientX: 500, clientY: 400 });
      fireEvent.contextMenu(listbox(), { button: 0, ctrlKey: true });
      expect(shown).toHaveLength(1);
      fireEvent.contextMenu(row('Oldest'), { button: 2 });
      expect(shown[1]!.target).toBe(row('Oldest'));
      expect(row('Oldest')).toHaveAttribute('aria-selected', 'true');
    } finally {
      window.removeEventListener('contextmenu', listen);
    }
  });

  it('is the one of the selected commit when it’s opened with the keyboard', async () => {
    const { host, user } = await open('graph');
    // Nothing selected: nothing about a commit.
    expect(menuFor(contextOf(listbox()), 'gitplex.graph')).toEqual([]);
    listbox().focus();
    await user.keyboard('{ArrowDown}');
    expect(contextOf(listbox())).toMatchObject({ gitplexCommit: OID('a'), gitplexHead: true, preventDefaultContextMenuItems: true });
    expect(menuFor(contextOf(listbox()), 'gitplex.graph')).toContain('commit.uncommit');
    await user.keyboard('{ArrowDown}');
    // A row says its own, and nothing of the selected one is left over.
    expect(contextOf(row('Newest'))).toMatchObject({ gitplexCommit: OID('a'), gitplexHead: true, gitplexInHead: true });
    expect(contextOf(row('Oldest'))).toMatchObject({ gitplexCommit: OID('c'), gitplexHead: false, gitplexHasParent: false });
    choose(host, listbox(), 'commit.cherryPick');
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'cherryPick', commit: OID('d') }]));
  });

  it('knows which commits the current branch has', async () => {
    await open('graph');
    expect(menuFor(contextOf(row('Oldest')), 'gitplex.graph')).not.toContain('commit.cherryPick');
    expect(menuFor(contextOf(row('Elsewhere')), 'gitplex.graph')).not.toContain('commit.revert');
    expect(contextOf(row('Elsewhere'))).toMatchObject({ gitplexInHead: false, gitplexNotInHead: true, gitplexEditable: false });
  });

  it('offers both ways when the loaded commits don’t say', async () => {
    const { host, user } = await open('graph', {
      handlers: { searchHistory: () => ({ commits: [commit({ oid: OID('e'), subject: 'Long ago' })], hasMore: false }) },
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'Text in files');
    await user.type(screen.getByLabelText('Find commits'), 'x{Enter}');
    await waitFor(() => expect(screen.getByText('Long ago')).toBeInTheDocument());
    const menu = menuFor(contextOf(row('Long ago')), 'gitplex.graph');
    expect(menu).toEqual(expect.arrayContaining(['commit.cherryPick', 'commit.revert', 'commit.goBack']));
    expect(menu).not.toContain('commit.edit');
    choose(host, row('Long ago'), 'commit.revert');
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'revert', commit: OID('e') }]));
  });

  it('starts no second action while one runs, like the buttons', async () => {
    const { host } = await open('graph', { handlers: { execute: () => new Promise(() => {}) } });
    choose(host, row('Middle'), 'commit.revert');
    await waitFor(() => expect(host.executed()).toHaveLength(1));
    await waitFor(() => expect(row('Middle')).toHaveAttribute('aria-selected', 'true'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    choose(host, row('Middle'), 'commit.revert');
    choose(host, row('Middle'), 'commit.tag');
    choose(host, label('feature'), 'branch.merge');
    // What changes nothing still works, as its button does.
    choose(host, row('Middle'), 'commit.search');
    await waitFor(() => expect(host.sent('openSearch')).toEqual([{ version: OID('b') }]));
    expect(planned(host)).toEqual([{ type: 'revert', commit: OID('b') }]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('leaves an open dialog alone', async () => {
    const { host } = await open('graph');
    choose(host, row('Middle'), 'commit.tag');
    await screen.findByRole('dialog');
    await settle(host);
    send(host, 'commit.revert', { ...contextOf(row('Middle')), webview: 'gitplex.graph' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(planned(host)).toEqual([{ type: 'createTag', name: '', commit: OID('b'), message: '' }]);
  });

  it.each<[MenuAction, string, string]>([
    ['commit.uncommit', OID('b'), 'That isn’t possible for this commit anymore.'],
    ['commit.goBack', OID('a'), 'That isn’t possible for this commit anymore.'],
    ['commit.revert', OID('d'), 'That isn’t possible for this commit anymore.'],
    ['commit.tag', OID('9'), 'That commit isn’t shown anymore.'],
  ])('says why %s doesn’t work anymore', async (action, oid, message) => {
    const { host } = await open('graph');
    send(host, action, { gitplexRoot: '/project', webview: 'gitplex.graph', webviewSection: 'commit', gitplexCommit: oid });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(done(host)).toEqual([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('doesn’t blame a merge when the commit isn’t in the branch anymore', async () => {
    const list = [
      commit({ oid: OID('a'), parents: [OID('b'), OID('c')], subject: 'Merge' }),
      commit({ oid: OID('d'), parents: [OID('b')], subject: 'Elsewhere' }),
      commit({ oid: OID('b'), parents: [OID('c')], subject: 'Middle' }),
      commit({ oid: OID('c'), parents: [], subject: 'Oldest' }),
    ];
    const { host } = await open('graph', { list });
    send(host, 'commit.edit', { gitplexRoot: '/project', webview: 'gitplex.graph', webviewSection: 'commit', gitplexCommit: OID('d') });
    expect(await screen.findByText('That isn’t possible for this commit anymore.')).toBeInTheDocument();
    expect(screen.queryByText(/there’s a merge after it/)).not.toBeInTheDocument();
  });

  it('says why a commit can’t be edited anymore', async () => {
    const list = [commit({ oid: OID('a'), parents: [OID('b'), OID('c')], subject: 'Merge' }), ...commits.slice(2)];
    const { host } = await open('graph', { list });
    send(host, 'commit.edit', { gitplexRoot: '/project', webview: 'gitplex.graph', webviewSection: 'commit', gitplexCommit: OID('b') });
    expect(await screen.findByText('This commit can’t be edited, because there’s a merge after it.')).toBeInTheDocument();
  });

  it('checks again with the details', async () => {
    const answer = (more: object) => ({
      getCommit: ({ oid }: { oid: string }) => ({ ...commits.find((c) => c.oid === oid)!, body: '', files: [], published: false, signature: null, inHead: true, ...more }),
    });
    const { host } = await open('graph', { handlers: answer({}) });
    choose(host, row('Middle'), 'commit.split');
    expect(await screen.findByText('This commit changes no files, so there’s nothing to split.')).toBeInTheDocument();
    cleanup();
    const other = await open('graph', { handlers: answer({ inHead: false }) });
    choose(other.host, row('Middle'), 'commit.combine');
    expect(await screen.findByText('That isn’t possible for this commit anymore.')).toBeInTheDocument();
    expect(done(other.host)).toEqual([]);
  });

  it('says what went wrong when the details can’t be read', async () => {
    const { host } = await open('graph', {
      handlers: {
        getCommit: () => {
          throw new Error('Bad object.');
        },
      },
    });
    choose(host, row('Middle'), 'commit.changeMessage');
    await waitFor(() => expect(screen.getAllByText('Bad object.').length).toBeGreaterThan(1));
    expect(done(host)).toEqual([]);
  });

  it('opens the editor with the whole message, ready to change', async () => {
    const { host, user } = await open('graph');
    choose(host, row('Middle'), 'commit.changeMessage');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('combobox', { name: 'What to do with Middle' })).toHaveValue('reword');
    expect(dialog.getByRole('combobox', { name: 'What to do with Newest' })).toHaveValue('pick');
    const message = dialog.getByRole('textbox', { name: 'New message for Middle' });
    expect(message).toHaveValue('Middle\n\nWhy it matters.\nAnd more.');
    expect(message).toHaveFocus();
    await user.type(message, ' Better.');
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Do it now' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Do it now' }));
    await waitFor(() =>
      expect(host.executed()).toEqual([
        {
          type: 'rebase',
          base: OID('c'),
          items: [
            { commit: OID('b'), action: 'reword', message: 'Middle\n\nWhy it matters.\nAnd more. Better.' },
            { commit: OID('a'), action: 'pick' },
          ],
        },
      ]),
    );
  });

  it('works with the keys again when the menu is closed without choosing', async () => {
    await open('graph');
    const row = screen.getByRole('option', { name: /Newest/ });
    fireEvent.click(row);
    listbox().focus();
    fireEvent.contextMenu(row);
    // VS Code takes the focus for its menu, and gives it back to the page only.
    listbox().blur();
    fireEvent.focus(window);
    expect(listbox()).toHaveFocus();
    // Only once: later, the focus is where the user left it.
    listbox().blur();
    fireEvent.focus(window);
    expect(document.body).toHaveFocus();
  });

  it('leaves the focus alone when something else has it after the menu', async () => {
    await open('graph');
    fireEvent.contextMenu(screen.getByRole('option', { name: /Newest/ }));
    const search = screen.getByRole('searchbox');
    search.focus();
    fireEvent.focus(window);
    expect(search).toHaveFocus();
  });

  it('gives the focus back to the list when the dialog closes', async () => {
    const { host, user } = await open('graph');
    choose(host, row('Middle'), 'commit.tag');
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(listbox()).toHaveFocus());
  });

  it('only keeps Cut, Copy and Paste away from rows', async () => {
    const { user } = await open('graph');
    await user.click(row('Middle'));
    const panel = await screen.findByRole('complementary', { name: 'Commit details' });
    for (const element of [screen.getByLabelText('Find commits'), panel, within(panel).getByRole('heading', { level: 2 })]) {
      expect(contextOf(element)).toEqual({});
    }
  });
});

describe('the labels in the graph', () => {
  it('have the menu of their branch or tag, and not of the commit', async () => {
    await open('graph');
    expect(menuFor(contextOf(label('feature')), 'gitplex.graph')).toEqual([
      'branch.switch',
      'branch.newBranch',
      'branch.merge',
      'branch.update',
      'branch.compare',
      'branch.rename',
      'branch.delete',
      'branch.worktree',
      'branch.copyName',
      'branch.openWebsite',
      'branch.copyLink',
    ]);
    expect(menuFor(contextOf(label('origin/only')), 'gitplex.graph')).toEqual([
      'branch.track',
      'branch.newBranch',
      'branch.merge',
      'branch.compare',
      'branch.deleteRemote',
      'branch.copyName',
      'branch.openWebsite',
      'branch.copyLink',
    ]);
    expect(menuFor(contextOf(label('v1')), 'gitplex.graph')).toEqual(['tag.newBranch', 'tag.delete', 'tag.copyName']);
    // Inner parts of a label belong to it, and the inner context wins over the row’s.
    expect(contextOf(label('feature').querySelector('.ref-name')!)).toMatchObject({ webviewSection: 'branch', gitplexRef: 'refs/heads/feature' });
  });

  it.each<[MenuAction, string, object]>([
    ['branch.switch', 'feature', { type: 'switchBranch', branch: 'feature' }],
    ['branch.newBranch', 'origin/only', { type: 'createBranch', name: '', startPoint: 'refs/remotes/origin/only', checkout: true }],
    ['branch.merge', 'feature', { type: 'merge', source: 'feature', strategy: 'auto' }],
    ['tag.newBranch', 'v1', { type: 'createBranch', name: '', startPoint: 'refs/tags/v1', checkout: true }],
    ['tag.delete', 'v1', { type: 'deleteTag', tag: 'v1', onRemote: false }],
  ])('runs %s on %s', async (action, name, operation) => {
    const { host } = await open('graph');
    choose(host, label(name), action);
    await settle(host);
    expect(planned(host)[0]).toEqual(operation);
  });

  it.each<[MenuAction, string, string]>([
    ['branch.merge', 'refs/heads/gone', 'That branch isn’t there anymore.'],
    ['tag.delete', 'refs/tags/gone', 'That tag isn’t there anymore.'],
    ['branch.delete', 'refs/heads/main', 'That isn’t possible for this branch anymore.'],
  ])('says why %s of %s doesn’t work', async (action, ref, message) => {
    const { host } = await open('graph');
    send(host, action, { gitplexRoot: '/project', webview: 'gitplex.graph', webviewSection: action.split('.')[0], gitplexRef: ref });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(done(host)).toEqual([]);
  });
});

describe('the menu of a branch in the sidebar', () => {
  const click = (name: string | RegExp) => () => screen.getByRole('button', { name, hidden: true });
  const cases: [MenuAction, string, () => HTMLElement, string?][] = [
    ['branch.switch', 'feature', () => screen.getByTitle('Switch to feature')],
    ['branch.track', 'origin/only', () => screen.getByTitle('Work on origin/only'), 'Remote branches'],
    ['branch.merge', 'feature', click('Merge feature into the current branch')],
    ['branch.merge', 'origin/only', click('Merge origin/only into the current branch'), 'Remote branches'],
    ['branch.update', 'feature', click('Update feature without switching to it')],
    ['branch.compare', 'feature', click('Compare feature with the current branch')],
    ['branch.compare', 'origin/only', click('Compare origin/only with the current branch'), 'Remote branches'],
    ['branch.rename', 'taken', click('Rename taken')],
    ['branch.delete', 'feature', click('Delete feature')],
    ['branch.deleteRemote', 'origin/only', click('Delete origin/only on the remote'), 'Remote branches'],
    ['branch.worktree', 'feature', click('Open feature in its own folder')],
    ['branch.openWebsite', 'feature', click('Open feature on GitHub')],
    ['branch.copyLink', 'feature', click('Copy link to feature')],
  ];

  it.each(cases)('does with %s on %s what its button does', async (action, name, button, list) => {
    const first = await open('sidebar');
    await first.user.click(button());
    const expected = await settle(first.host);
    cleanup();

    const { host } = await open('sidebar');
    choose(host, branchRow(name, list), action, 'sidebar');
    expect(await settle(host)).toEqual(expected);
  });

  it('starts a new branch from the full name', async () => {
    const { host } = await open('sidebar');
    choose(host, branchRow('origin/only', 'Remote branches'), 'branch.newBranch', 'sidebar');
    await settle(host);
    expect(planned(host)[0]).toEqual({ type: 'createBranch', name: '', startPoint: 'refs/remotes/origin/only', checkout: true });
  });

  it('leaves out what makes no sense for the current branch, or one that’s open elsewhere', async () => {
    await open('sidebar');
    const menu = (name: string) => menuFor(contextOf(within(branchRow(name)).getByText(name)), 'gitplex.sidebar');
    expect(menu('main')).toEqual(['branch.newBranch', 'branch.rename', 'branch.copyName', 'branch.openWebsite', 'branch.copyLink']);
    expect(menu('taken')).toEqual(['branch.newBranch', 'branch.merge', 'branch.compare', 'branch.rename', 'branch.copyName']);
    expect(contextOf(branchRow('main'))).toMatchObject({ preventDefaultContextMenuItems: true, gitplexRoot: '/project' });
    expect(contextOf(screen.getByRole('button', { name: 'New branch' }))).toEqual({ gitplexRoot: '/project' });
  });

  it('gives the focus back to the row when the dialog closes', async () => {
    const { host, user } = await open('sidebar');
    // Clicked beside the button, so the row has nothing that can have the focus.
    choose(host, branchRow('feature'), 'branch.rename', 'sidebar');
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByTitle('Switch to feature')).toHaveFocus());
  });

  it('starts nothing while something runs', async () => {
    const { host } = await open('sidebar', { handlers: { execute: () => new Promise(() => {}) } });
    choose(host, branchRow('feature'), 'branch.switch', 'sidebar');
    await waitFor(() => expect(host.executed()).toHaveLength(1));
    await waitFor(() => expect(screen.getByTitle('Switch to feature')).toBeDisabled());
    choose(host, branchRow('feature'), 'branch.merge', 'sidebar');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(planned(host)).toHaveLength(1);
  });

  it.each(['fix/"quoted"', '<img>', "it's", 'rocket-🚀', 'a&amp;b', 'שלום'])('works with a branch named %s', async (name) => {
    const { host } = await open('sidebar', { repo: { refs: [...refs, local(name)] } });
    const element = screen.getByTitle(`Switch to ${name}`).closest('li')!;
    expect(contextOf(element)).toMatchObject({ gitplexRef: `refs/heads/${name}` });
    expect(document.querySelector('[data-vscode-context] img:not(.avatar)')).toBeNull();
    choose(host, element, 'branch.merge', 'sidebar');
    await settle(host);
    expect(planned(host)[0]).toEqual({ type: 'merge', source: name, strategy: 'auto' });
  });
});
