import { describe, expect, it } from 'vitest';
import { COPIED, isCopy, MENU, MENU_ACTIONS, type MenuAction, type MenuSection } from '../../src/shared/menu';
import type { RepoState, WebsiteInfo } from '../../src/shared/types';
import { BRANCH_ACTIONS, branchContext, branchFacts, namesOnRemote, TAG_ACTIONS, tagContext } from '../../webview/src/lib/branchActions';
import { COMMIT_ACTIONS, commitContext, type CommitFacts } from '../../webview/src/lib/commitActions';
import { menuFor } from '../helpers/menu';
import { local, OID, remote, repoState, tag } from '../helpers/state';

const sections = Object.keys(MENU) as MenuSection[];

describe('the tables of actions', () => {
  it('has an action in a table for every entry that a view runs', () => {
    const tables = { commit: COMMIT_ACTIONS, branch: BRANCH_ACTIONS, tag: TAG_ACTIONS };
    for (const section of sections) {
      const inMenu = MENU_ACTIONS.filter((action) => action.startsWith(`${section}.`) && !isCopy(action)).map((action) => action.split('.')[1]);
      const inTable = tables[section].map(({ id }) => id);
      expect(inTable).toEqual(expect.arrayContaining(inMenu));
      // The others only have a button.
      const buttonsOnly = inTable.filter((id) => !inMenu.includes(id)).sort();
      expect(buttonsOnly).toEqual(
        {
          commit: ['addToCommit', 'bisect', 'changeAuthor', 'pickFiles', 'pushUpTo', 'revertFromHere', 'saveArchive', 'savePatch', 'stopHere'],
          branch: ['setUpstream'],
          tag: [],
        }[section],
      );
      expect(new Set(inTable).size).toBe(inTable.length);
    }
    expect(COPIED.every((action) => MENU_ACTIONS.includes(action))).toBe(true);
  });
});

/** Every combination of the values. */
function combinations<T extends Record<string, readonly unknown[]>>(values: T): { [K in keyof T]: T[K][number] }[] {
  return Object.entries(values).reduce<object[]>((all, [key, options]) => all.flatMap((one) => options.map((option) => ({ ...one, [key]: option }))), [{}]) as never;
}

const names = (section: MenuSection, applies: (id: string) => boolean) =>
  MENU[section]
    .flat()
    .filter((name) => isCopy(`${section}.${name}` as MenuAction) || applies(name))
    .map((name) => `${section}.${name}`);

describe('the `when` clauses and the tables', () => {
  it('agree for every kind of commit', () => {
    const all = combinations({
      isHead: [true, false],
      inHead: [true, false, null],
      editable: [true, false],
      parents: [0, 1, 2],
      branch: ['main', null],
      headOid: [OID('a'), null],
      expert: [true, false],
      website: [true, false],
    });
    for (const { isHead, branch, headOid, ...rest } of all) {
      if (isHead && !headOid) continue;
      const repo = repoState({ head: { ...repoState().head, branch, oid: headOid } });
      const facts: CommitFacts = { ...rest, repo, oid: isHead ? OID('a') : OID('c') };
      const expected = names('commit', (id) => COMMIT_ACTIONS.find((action) => action.id === id)!.applies(facts));
      expect(menuFor(commitContext(facts), 'gitplex.graph'), JSON.stringify({ isHead, branch, headOid, ...rest })).toEqual(expected);
    }
  });

  it('agree for every kind of branch', () => {
    const all = combinations({
      kind: ['local', 'remote'],
      current: [true, false],
      elsewhere: [true, false],
      link: ['none', 'linked', 'gone'],
      ahead: [0, 1],
      behind: [0, 1],
      headOid: [OID('a'), null],
      site: [true, false],
    });
    const website: WebsiteInfo = { available: true, name: 'GitHub', request: 'pull request' };
    let seen = 0;
    for (const { kind, current, elsewhere, link, ahead, behind, headOid, site } of all) {
      const branch = (kind === 'local' ? local : remote)(kind === 'local' ? 'topic' : 'origin/topic', {
        ahead,
        behind,
        ...(link === 'none' ? {} : { upstream: 'origin/topic', upstreamGone: link === 'gone' }),
      });
      const repo = repoState({
        head: { ...repoState().head, branch: current ? 'topic' : 'main', oid: headOid },
        refs: [branch],
        worktrees: elsewhere ? [{ path: '/other', name: 'other', branch: 'topic', current: false } as RepoState['worktrees'][number]] : [],
      });
      const facts = branchFacts(repo, branch, { website: site ? website : null, chooseUpstream: true, onRemote: namesOnRemote(repo) });
      const expected = names('branch', (id) => BRANCH_ACTIONS.find((action) => action.id === id)!.applies(facts));
      for (const view of ['gitplex.graph', 'gitplex.sidebar']) expect(menuFor(branchContext(facts), view), JSON.stringify(branchContext(facts))).toEqual(expected);
      seen += expected.includes('branch.update') ? 1 : 0;
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('offers every entry of a tag', () => {
    expect(menuFor(tagContext(tag('v1')), 'gitplex.graph')).toEqual(['tag.newBranch', 'tag.delete', 'tag.copyName']);
  });
});
