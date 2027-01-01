import { describe, expect, it } from 'vitest';
import { MENU_HINTS, parseMenuArgument } from '../../src/host/menu';
import { parseWebviewMessage } from '../../src/host/validate';
import { MENU, MENU_ACTIONS, type MenuSection } from '../../src/shared/menu';
import type { CommitSummary } from '../../src/shared/types';
import { editableLine, historyOfHead, lineBetween } from '../../webview/src/lib/history';
import { manifest, matches, menuFor } from '../helpers/menu';
import { commit, OID } from '../helpers/state';

const { commands, menus } = manifest.contributes;
const entries = menus['webview/context'];
const ids = MENU_ACTIONS.map((action) => `gitplex.menu.${action}`);
const sections = Object.keys(MENU) as MenuSection[];

describe('the menus in package.json', () => {
  it('has a command for every action, and no other one for the menus', () => {
    expect(commands.map(({ command }) => command).filter((command) => command.startsWith('gitplex.menu.'))).toEqual(ids);
    expect(entries.map(({ command }) => command)).toEqual(ids);
  });

  it('hides every one of them from the command palette', () => {
    expect(menus.commandPalette).toEqual(ids.map((command) => ({ command, when: 'false' })));
  });

  it('has them in the order and groups of the list', () => {
    for (const section of sections) {
      const expected = MENU[section].flatMap((group, g) => group.map((name, i) => [`gitplex.menu.${section}.${name}`, `${g + 1}_${section}@${i + 1}`]));
      expect(entries.filter(({ command }) => command.startsWith(`gitplex.menu.${section}.`)).map(({ command, group }) => [command, group])).toEqual(expected);
    }
  });

  it('ends the titles of those that ask for more with “…”', () => {
    const titles = Object.fromEntries(commands.map(({ command, title }) => [command.replace('gitplex.menu.', ''), title]));
    expect(MENU_ACTIONS.filter((action) => titles[action]!.endsWith('…'))).toEqual([
      'commit.newBranch',
      'commit.changeMessage',
      'commit.edit',
      'commit.split',
      'commit.combine',
      'commit.moveCommits',
      'commit.goBack',
      'commit.moveBranch',
      'commit.tag',
      'branch.newBranch',
      'branch.merge',
      'branch.rename',
      'branch.delete',
      'branch.deleteRemote',
      'branch.worktree',
      'tag.newBranch',
      'tag.delete',
      'commits.combine',
      'commits.revert',
      'commits.copy',
    ]);
    expect(titles['commit.cherryPick']).toBe('Copy to Current Branch');
  });

  it('only shows commits and tags in the graph', () => {
    const context = (section: string) => ({
      webviewSection: section,
      gitplexEditable: true,
      gitplexWeb: true,
      gitplexOnBranch: true,
      gitplexHasParent: true,
    });
    expect(menuFor(context('commit'), 'gitplex.graph').length).toBeGreaterThan(10);
    expect(menuFor(context('commit'), 'gitplex.sidebar')).toEqual([]);
    expect(menuFor(context('tag'), 'gitplex.sidebar')).toEqual([]);
    expect(menuFor(context('branch'), 'gitplex.setup')).toEqual([]);
    expect(menuFor({}, 'gitplex.graph')).toEqual([]);
  });

  it('is read by the tests as VS Code reads it', () => {
    expect(matches("a == 'x y' && !b", { a: 'x y' })).toBe(true);
    expect(matches('(a || b) && c', { b: true })).toBe(false);
    expect(matches('a || b && c', { a: true })).toBe(true);
    expect(() => matches('a > 1', {})).toThrow();
  });
});

describe('the argument of a command', () => {
  const gitplexRoot = '/project';
  const commitClick = { gitplexRoot, webview: 'gitplex.graph', webviewSection: 'commit', gitplexCommit: OID('a') };
  const branchClick = { gitplexRoot, webview: 'gitplex.sidebar', webviewSection: 'branch', gitplexRef: 'refs/heads/main' };
  const tagClick = { gitplexRoot, webview: 'gitplex.graph', webviewSection: 'tag', gitplexRef: 'refs/tags/v1' };

  it('is read, and anything more is left behind', () => {
    const more = { preventDefaultContextMenuItems: true, gitplexHead: false, command: 'rm', extra: { deep: 1 } };
    expect(parseMenuArgument('commit.revert', { ...commitClick, ...more })).toEqual({ view: 'gitplex.graph', root: '/project', target: { commit: OID('a') } });
    expect(parseMenuArgument('branch.delete', branchClick)).toEqual({ view: 'gitplex.sidebar', root: '/project', target: { ref: 'refs/heads/main' } });
    expect(parseMenuArgument('tag.delete', { ...tagClick, gitplexCommit: OID('b') })).toEqual({ view: 'gitplex.graph', root: '/project', target: { ref: 'refs/tags/v1' } });
    expect(parseMenuArgument('commit.copyId', { ...commitClick, gitplexCommit: 'b'.repeat(64) })).not.toBeNull();
  });

  it.each(['refs/heads/fix/"quoted"', 'refs/heads/<b>', "refs/heads/it's", 'refs/heads/🚀', 'refs/remotes/origin/a&b'])('takes the name %s', (gitplexRef) => {
    expect(parseMenuArgument('branch.merge', { ...branchClick, gitplexRef })?.target).toEqual({ ref: gitplexRef });
  });

  it.each([
    ['nothing', 'commit.revert', undefined],
    ['null', 'commit.revert', null],
    ['text', 'commit.revert', OID('a')],
    ['a list', 'commit.revert', [commitClick]],
    ['no view', 'commit.revert', { ...commitClick, webview: undefined }],
    ['another view', 'commit.revert', { ...commitClick, webview: 'gitplex.sidebar' }],
    ['a tag in the sidebar', 'tag.delete', { ...tagClick, webview: 'gitplex.sidebar' }],
    ['another section', 'commit.revert', { ...commitClick, webviewSection: 'branch' }],
    ['no commit', 'commit.revert', { ...commitClick, gitplexCommit: undefined }],
    ['a number', 'commit.revert', { ...commitClick, gitplexCommit: 12 }],
    ['a short ID', 'commit.revert', { ...commitClick, gitplexCommit: 'abc1234' }],
    ['an option for a commit', 'commit.revert', { ...commitClick, gitplexCommit: '--all' }],
    ['no repository', 'commit.revert', { ...commitClick, gitplexRoot: undefined }],
    ['a root that isn’t text', 'commit.revert', { ...commitClick, gitplexRoot: 1 }],
    ['a name without refs/', 'branch.delete', { ...branchClick, gitplexRef: 'main' }],
    ['an option for a branch', 'branch.delete', { ...branchClick, gitplexRef: '-D' }],
    ['a range', 'branch.delete', { ...branchClick, gitplexRef: 'refs/heads/a..b' }],
    ['a space', 'branch.delete', { ...branchClick, gitplexRef: 'refs/heads/a b' }],
    ['a tag for a branch', 'branch.delete', { ...branchClick, gitplexRef: 'refs/tags/v1' }],
    ['a branch for a tag', 'tag.delete', { ...tagClick, gitplexRef: 'refs/heads/main' }],
    ['another ref', 'branch.delete', { ...branchClick, gitplexRef: 'refs/stash' }],
  ] as const)('refuses %s', (_name, action, argument) => {
    expect(parseMenuArgument(action, argument)).toBeNull();
  });

  const ids = (count: number) => Array.from({ length: count }, (_, i) => i.toString(16).padStart(40, '0'));
  const severalClick = { gitplexRoot, webview: 'gitplex.graph', webviewSection: 'commits', gitplexCommits: ids(2) };

  it.each([2, 200])('takes %i commits, and leaves the rest behind', (count) => {
    const more = { gitplexCommit: OID('a'), gitplexCanRevert: true };
    expect(parseMenuArgument('commits.revert', { ...severalClick, ...more, gitplexCommits: ids(count) })).toEqual({
      view: 'gitplex.graph',
      root: '/project',
      target: { commits: ids(count) },
    });
  });

  it.each([
    ['no list', { gitplexCommits: undefined }],
    ['one commit', { gitplexCommits: ids(1) }],
    ['none', { gitplexCommits: [] }],
    ['201 commits', { gitplexCommits: ids(201) }],
    ['the same twice', { gitplexCommits: [OID('a'), OID('a')] }],
    ['a short ID', { gitplexCommits: [OID('a'), 'abc1234'] }],
    ['an option', { gitplexCommits: [OID('a'), '--all'] }],
    ['text', { gitplexCommits: OID('a') }],
    ['the sidebar', { webview: 'gitplex.sidebar' }],
    ['a single commit’s row', { webviewSection: 'commit' }],
  ])('refuses several with %s', (_name, change) => {
    expect(parseMenuArgument('commits.copyIds', { ...severalClick, ...change })).toBeNull();
  });

  it('refuses the same for the button that copies IDs', () => {
    const message = (commits: unknown) => parseWebviewMessage({ kind: 'request', id: 1, method: 'copyIds', params: { commits } });
    expect(message(ids(2))).not.toBeNull();
    expect(message(ids(200))).not.toBeNull();
    for (const bad of [ids(1), ids(201), [OID('a'), OID('a')], [OID('a'), 'HEAD'], OID('a'), undefined]) expect(message(bad)).toBeNull();
  });

  it('says where to right-click', () => {
    expect(MENU_HINTS.commit).toBe('Right-click a commit in the graph for this.');
  });
});

const id = (number: number) => number.toString(16).padStart(40, '0');
const node = (number: number, ...parents: number[]): CommitSummary => commit({ oid: id(number), parents: parents.map(id) });

describe('what HEAD has', () => {
  // 1 merges 3 into 2, and 5 is on a branch of its own.
  const list = [node(5, 2), node(1, 2, 3), node(2, 4), node(3, 4), node(4)];

  it('follows every parent', () => {
    expect(historyOfHead(list, id(1))).toEqual(new Set([1, 2, 3, 4].map(id)));
    expect(historyOfHead(list, id(3))).toEqual(new Set([3, 4].map(id)));
  });

  it('is unknown without HEAD among the commits', () => {
    expect(historyOfHead(list, id(9))).toBeNull();
    expect(historyOfHead(list, null)).toBeNull();
    expect(historyOfHead([], id(1))).toBeNull();
  });

  it('stays fast with 10,000 commits', () => {
    const long = Array.from({ length: 10_000 }, (_, i) => node(i, ...(i < 9999 ? [i + 1] : []), ...(i < 9990 ? [i + 7] : [])));
    const started = performance.now();
    expect(historyOfHead(long, id(0))!.size).toBe(10_000);
    expect(editableLine(long, id(9995), 100)).toHaveLength(5);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('can edit the line down to the first merge, as the panel works it out', () => {
    const lists = [
      list,
      [node(1, 2), node(2, 3), node(3, 4, 5), node(4), node(5)],
      [node(1, 2), node(2, 9)],
      Array.from({ length: 130 }, (_, i) => node(i + 1, i + 2)),
    ];
    for (const commits of lists) {
      for (const head of [id(1), id(2), null]) {
        const line = editableLine(commits, head, 100);
        for (const { oid } of commits) {
          const between = lineBetween(commits, head, oid, 101);
          const panel = between && between.length <= 100 ? between : null;
          const at = line.findIndex((candidate) => candidate.oid === oid);
          expect(at === -1 ? null : line.slice(0, at + 1)).toEqual(panel);
        }
      }
    }
    expect(editableLine(lists[3]!, id(1), 100)).toHaveLength(100);
  });
});
