import { describe, expect, it } from 'vitest';
import { operationSchema } from '../../src/host/validate';
import { ACTIONS, action, GROUPS, LEADS_TO, normalize, searchActions, suggestedActions } from '../../webview/src/lib/actions';
import { local, repoState, tag } from '../helpers/state';

const ids = ACTIONS.map((entry) => entry.id);
const found = (query: string) => searchActions(query).map((entry) => entry.id);
const rich = repoState({
  staged: [{ path: 'a', kind: 'modified' }],
  unstaged: [{ path: 'b', kind: 'modified' }],
  stashes: [{ oid: 'a'.repeat(40), name: 'x', branch: 'main', date: 0 }],
  refs: [local('main'), local('feature'), tag('v1')],
  remotes: ['origin', 'upstream'],
  undo: { id: '1', label: 'x', time: 0 },
  redo: { id: '2', label: 'y', time: 0 },
  inProgress: null,
  notes: 'c'.repeat(40),
});

describe('the table of actions', () => {
  it('has an entry, or a reason for leaving it out, for every operation', () => {
    for (const [type, leadsTo] of Object.entries(LEADS_TO)) {
      if (typeof leadsTo === 'string') expect(ids, type).toContain(leadsTo);
      else expect(leadsTo.leftOut.length, type).toBeGreaterThan(10);
    }
  });

  it('covers exactly the operations that the host accepts', () => {
    const accepted = operationSchema.options.map((option) => option.shape.type.value as string);
    expect(Object.keys(LEADS_TO).sort()).toEqual(accepted.sort());
  });

  it('uses each id once, and says what every entry does', () => {
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of ACTIONS) {
      expect(entry.title, entry.id).toMatch(/^[A-Z][^.]*$/);
      expect(entry.sentence, entry.id).toMatch(/\.$/);
      expect(entry.words.length, entry.id).toBeGreaterThan(0);
      expect(`${entry.title}${entry.sentence}`, entry.id).not.toMatch(/[·→"]/);
    }
  });

  it('only starts operations that the host accepts', () => {
    for (const entry of ACTIONS) {
      const choice = entry.choose(rich, 'expert');
      if (choice.kind === 'start') expect(operationSchema.safeParse(choice.operation).success, entry.id).toBe(true);
    }
  });

  it('tells beginners to switch modes before it names what only experts see', () => {
    for (const entry of ACTIONS.filter(({ expert }) => expert)) {
      const choice = entry.choose(rich, 'beginner');
      if (choice.kind === 'guide') expect(choice.instruction, entry.id).toMatch(/^Switch to Expert mode/);
    }
  });
});

describe('what can’t work now', () => {
  const reason = (id: string, state: Parameters<typeof repoState>[0]) => action(id)!.unavailable!(repoState(state));
  const noCommits = { head: { ...repoState().head, oid: null }, refs: [] };
  const detached = { head: { ...repoState().head, branch: null } };

  it('is nothing in a repository with everything', () => {
    const off = ACTIONS.filter((entry) => entry.unavailable?.(rich)).map(({ id }) => id);
    expect(off).toEqual(['commitWithoutChanges', 'forgetSolution', 'abort', 'getFullHistory', 'removeWorktree', 'showAllFolders']);
  });

  it('is explained for a project with no commits', () => {
    for (const id of ['createBranch', 'uncommit', 'rebase', 'push', 'compare', 'bisect', 'searchFiles']) {
      const entry = id === 'rebase' ? 'editCommits' : id;
      expect(reason(entry, noCommits), entry).toBeTruthy();
    }
  });

  it('is explained without a remote', () => {
    for (const id of ['fetch', 'pull', 'push', 'forcePush', 'trackBranch', 'testConnection', 'getPullRequest']) {
      expect(reason(id, { remotes: [] }), id).toBe('This project isn’t connected to a remote.');
    }
  });

  it('is explained while a merge is under way', () => {
    expect(reason('merge', { inProgress: 'merge' })).toBe('Finish or abort the merge first.');
    expect(reason('editCommits', { inProgress: 'rebase' })).toBe('Finish or abort the rebase first.');
    expect(reason('abort', { inProgress: 'merge' })).toBeNull();
  });

  it('is explained without a branch', () => {
    for (const id of ['push', 'pull', 'moveCommits', 'moveBranch']) expect(reason(id, detached), id).toBe('You aren’t on a branch.');
  });

  it('is explained when there’s nothing to do it with', () => {
    expect(reason('commit', {})).toBe('There are no changes.');
    expect(reason('addToCommit', {})).toBe('Stage some changes first.');
    expect(reason('applyStash', {})).toBe('There are no stashed changes.');
    expect(reason('deleteTag', {})).toBe('There are no tags.');
    expect(reason('switchBranch', { refs: [local('main')] })).toBe('You have no other branch.');
    expect(reason('undo', {})).toBe('There’s nothing to undo.');
    expect(reason('updateFork', {})).toBe('Connect the project this is a fork of first.');
    expect(reason('pull', { head: { ...repoState().head, upstream: null } })).toBe('This branch isn’t published yet.');
    expect(reason('bisect', { bisect: { start: 'main', terms: { bad: 'bad', good: 'good' }, bad: null, good: [], skipped: [], current: null, suspects: 0, checksLeft: 0, result: null } })).toMatch(/already/);
    expect(reason('commit', { staged: [{ path: 'a', kind: 'modified' }], conflicted: [{ path: 'b', kind: 'conflicted' }] })).toBe('Resolve the conflicts first.');
  });
});

describe('searching for an action', () => {
  it('finds nothing without words', () => {
    expect(found('')).toEqual([]);
    expect(found('   ')).toEqual([]);
  });

  it.each([
    ['cherry-pick', 'cherryPick'],
    ['reset --hard', 'moveBranch'],
    ['squash', 'editCommits'],
    ['reflog', 'undo'],
    ['undo my commit', 'uncommit'],
    ['wrong branch', 'moveCommits'],
    ['password', 'removeFromHistory'],
    ['password', 'testConnection'],
    ['rerere', 'setPreference'],
    ['stash pop', 'applyStash'],
    ['How do I go back?', 'goBack'],
    ['I committed a password', 'removeFromHistory'],
    ['who wrote this line', 'blame'],
  ])('finds “%s”', (query, id) => {
    expect(found(query)).toContain(id);
  });

  it('wants every typed word', () => {
    expect(found('stash delete')).toContain('dropStash');
    expect(found('stash delete zzz')).toEqual([]);
  });

  it('leaves out words that say nothing, unless there’s nothing else', () => {
    expect(found('how can I rename a branch')).toEqual(found('rename branch'));
    expect(found('to').length).toBeGreaterThan(0);
  });

  it('ignores case, accents and curly quotes', () => {
    expect(normalize('Ünstäge ’n “go”')).toBe('unstage \'n "go"');
    expect(found('CHERRY-PICK')).toEqual(found('cherry-pick'));
    expect(found('chérry')).toEqual(found('cherry'));
    expect(found('what’s new')).toContain('releaseNotes');
    expect(found('what\'s new')).toContain('releaseNotes');
  });

  it('puts a title that starts with the words first', () => {
    expect(found('rename')[0]).toBe('renameBranch');
    expect(found('tag')[0]).toBe('createTag');
    expect(found('merge')[0]).toBe('merge');
    expect(found('undo the')[0]).toBe('undo');
  });

  it('ranks title words above search words, and those above the sentence', () => {
    const entry = (id: string, title: string, words: string, sentence: string) => ({ ...action('undo')!, id, title, words, sentence });
    const list = [
      entry('sentence', 'One', 'x', 'About zebra.'),
      entry('words', 'Two', 'zebra', 'x.'),
      entry('titleWord', 'A zebra', 'x', 'x.'),
      entry('start', 'Zebra', 'x', 'x.'),
    ];
    expect(searchActions('zebra', list).map(({ id }) => id)).toEqual(['start', 'titleWord', 'words', 'sentence']);
  });

  it('puts the action that a Git command is for before others that mention it', () => {
    expect(found('cherry-pick')[0]).toBe('cherryPick');
    expect(found('revert')[0]).toBe('revert');
    expect(found('bisect')[0]).toBe('bisect');
  });

  it('puts what works now before what doesn’t, for equal matches', () => {
    const list = [
      { ...action('undo')!, id: 'blocked', unavailable: () => 'Not yet.' },
      { ...action('undo')!, id: 'works', unavailable: () => null },
    ];
    expect(searchActions('undo', list, repoState()).map(({ id }) => id)).toEqual(['works', 'blocked']);
    expect(searchActions('undo', list).map(({ id }) => id)).toEqual(['blocked', 'works']);
  });

  it('keeps the order of the table for equal matches', () => {
    const list = ['b', 'a', 'c'].map((id) => ({ ...action('undo')!, id, title: `Do ${id}` }));
    expect(searchActions('do', list).map(({ id }) => id)).toEqual(['b', 'a', 'c']);
  });

  it('copes with names that look like options or patterns', () => {
    for (const query of ['--all', '-', '(.*)', '[a', '"quoted"', 'héllo wörld']) expect(() => found(query)).not.toThrow();
  });
});

describe('what’s shown before anything is typed', () => {
  it('is grouped, and leaves advanced actions to the search', () => {
    const sections = suggestedActions('beginner');
    expect(sections.map(({ group }) => group)).toEqual([...GROUPS]);
    expect(sections.flatMap(({ actions }) => actions).every((entry) => !entry.expert)).toBe(true);
    expect(found('force push')).toContain('forcePush');
  });

  it('is shorter than everything', () => {
    expect(suggestedActions('expert').flatMap(({ actions }) => actions).length).toBeLessThan(ACTIONS.length / 2);
  });
});
