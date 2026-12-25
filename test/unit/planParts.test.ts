import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PlanContext } from '../../src/core/operations/context';
import { parsePatch } from '../../src/core/git/patch';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import { fitsOneCommand, replacement, touchedPaths } from '../../src/core/operations/planning';
import { rejectedTags } from '../../src/core/operations/planTags';
import type { CommitDetails, FileChange, RepoState } from '../../src/shared/types';
import { commit, context, local, OID, tag } from '../helpers/state';

const planned = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  if (!result.ok) throw new Error(result.problem);
  return { ...result.operation, commands: result.operation.plan.steps.map((step) => step.command) };
};
const problem = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  return result.ok ? null : result.problem;
};
const file = (path: string, kind: FileChange['kind'] = 'modified', origPath?: string): FileChange => ({
  path,
  kind,
  ...(origPath ? { origPath } : {}),
});

describe('stashing chosen files', () => {
  const stash = (...paths: string[]) => ({ type: 'stash' as const, message: '', untracked: true, paths });

  it('names only those files', () => {
    const { plan, commands, doneMessage } = planned(stash('a'), { unstaged: [file('a'), file('b')] });
    expect(commands).toEqual(['git stash push -- a']);
    expect(plan.files).toBeUndefined();
    expect(doneMessage).toBe('1 file went into the stash.');
    expect(planned(stash('new'), { unstaged: [file('a'), file('new', 'untracked')] }).commands).toEqual([
      'git stash push --include-untracked -- new',
    ]);
  });

  it('needs no names when everything is chosen', () => {
    expect(planned(stash('a', 'new'), { staged: [file('a')], unstaged: [file('a'), file('new', 'untracked')] }).commands).toEqual([
      'git stash push --include-untracked',
    ]);
  });

  it('keeps what’s staged elsewhere out of it', () => {
    const state = { staged: [file('b'), file('c', 'added'), file('to', 'renamed', 'from')], unstaged: [file('a'), file('b')] };
    const { plan, commands } = planned(stash('a'), state);
    expect(commands).toEqual(['git reset --quiet -- b c from to', 'git stash push -- a', 'git add --force -- c from to']);
    expect(plan.warnings).toEqual(['b won’t be staged anymore. The changes stay in your files.']);
  });

  it('doesn’t promise undo only for chosen files that are too large', () => {
    const state = { unstaged: [file('big', 'untracked'), file('a')] };
    const facts = { unrecoverable: ['big'] };
    expect(planned(stash('a'), state, facts).plan.undo.available).toBe(true);
    expect(planned(stash('big'), state, facts).plan.undo.available).toBe(false);
  });

  it('stops before the command gets too long', () => {
    const many = Array.from({ length: 300 }, (_, index) => file(`${'x'.repeat(100)}${index}`));
    const state = { unstaged: [...many, file('other')] };
    expect(problem(stash(...many.map(({ path }) => path)), state)).toContain('too many files');
  });
});

describe('splitting a commit', () => {
  const target = { ...commit({ oid: OID('c'), subject: 'Both' }), inHead: true, containsHead: false };
  const details = (files: FileChange[], overrides: Partial<CommitDetails> = {}): CommitDetails => ({
    ...target,
    body: '',
    files,
    published: false,
    signature: null,
    ...overrides,
  });
  const facts = (files = [file('a'), file('b')]) => ({ target, split: details(files), range: [commit({ subject: 'Next' })] });
  const split = (overrides = {}) =>
    ({ type: 'splitCommit' as const, commit: OID('c'), paths: ['a'], first: 'One', second: 'Both', ...overrides });

  it('shows each command, and leaves nobody in the middle', () => {
    const { plan, commands, rollback, script } = planned(split(), {}, facts());
    expect(commands).toEqual([
      `git rebase --interactive ${OID('b')}`,
      "git reset --quiet 'HEAD~1' -- b",
      'git commit --amend --no-verify --message One',
      `git reset --quiet ${OID('c')} -- b`,
      `git commit --no-verify --reuse-message=${OID('c')}`,
      'git rebase --continue',
    ]);
    expect(plan.todo).toEqual(['edit ccccccc Both', 'pick aaaaaaa Next']);
    expect(script!.todo).toEqual([`edit ${OID('c')}`, `pick ${OID('a')}`]);
    expect(rollback).toEqual([['reset', '--quiet', OID('c')], ['rebase', '--abort']]);
  });

  it('gives the second commit a new message only when there is one', () => {
    expect(planned(split({ second: 'Two' }), {}, facts()).commands).toContain('git commit --amend --no-verify --message Two');
  });

  it('starts at the root for the first commit', () => {
    const first = { ...target, parents: [] };
    const { commands } = planned(split(), {}, { ...facts(), target: first, range: [] });
    expect(commands.slice(0, 2)).toEqual(['git rebase --interactive --root', 'git rm --cached --quiet -- b']);
  });

  it('names branches that stay behind', () => {
    const refs = [local('main'), local('old', { oid: OID('c') }), local('else', { oid: OID('f') })];
    expect(planned(split(), { refs }, facts()).plan.warnings).toEqual(['“old” keeps the old commits.']);
    const tags = (count: number) => Array.from({ length: count }, (_, index) => ({ ...tag(`v${index}`), oid: OID('c') }));
    const warnings = (count: number) => planned(split(), { refs: [local('main'), ...tags(count)] }, facts()).plan.warnings;
    expect(warnings(2)).toEqual(['“v0” and “v1” keep the old commits.']);
    expect(warnings(9)).toEqual(['“v0”, “v1”, “v2”, “v3” and 5 others keep the old commits.']);
  });

  it('says nothing about older commits that stay as they are', () => {
    const range = [commit({ oid: OID('b'), parents: [] }), commit({ oid: OID('a') })];
    const refs = [local('main'), { ...tag('v1'), oid: OID('b') }, { ...tag('v2'), oid: OID('a') }];
    const items = [
      { commit: OID('b'), action: 'pick' as const },
      { commit: OID('a'), action: 'reword' as const, message: 'New' },
    ];
    expect(planned({ type: 'rebase', base: null, items }, { refs }, { range }).plan.warnings).toEqual(['“v2” keeps the old commits.']);
  });

  it('asks for lines when there’s only one file', () => {
    expect(problem(split({ paths: [] }), {}, facts([file('a')]))).toBe('Choose the lines for the first commit.');
    expect(problem(split(), {}, facts([file('a')]))).toBe('Leave at least one line for the second commit.');
    expect(problem(split(), {}, facts([]))).toBe('This commit doesn’t change any files.');
  });

  describe('by lines', () => {
    const parsed = parsePatch('diff --git a/a b/a\nindex 1..2 100644\n--- a/a\n+++ b/a\n@@ -1 +1,3 @@\n x\n+y\n+ü\n'.replace('ü', '\xc3\xbc'));
    if (typeof parsed === 'string') throw new Error(parsed);
    const byLines = { ...facts(), splitLines: new Map([['a', { ok: true as const, patch: parsed }]]) };
    const some = (lines: number[]) => split({ lines: [{ path: 'a', diff: parsed.id, lines }] });

    it('takes the other lines out, and puts them back afterwards', () => {
      const { plan, commands, input } = planned(some([1]), {}, byLines);
      expect(commands.slice(1, 5)).toEqual([
        "git reset --quiet 'HEAD~1' -- b",
        'git apply --whitespace=nowarn --cached --reverse -',
        'git commit --amend --no-verify --message One',
        `git reset --quiet ${OID('c')} -- b a`,
      ]);
      expect(plan.patch).toContain('+ü');
      expect(plan.patch).not.toContain('+y');
      expect(input!.toString()).toBe(plan.patch);
    });

    it('is the same as the whole file when every line is chosen', () => {
      const { plan, commands } = planned(some([1, 2]), {}, byLines);
      expect(commands).toEqual(planned(split(), {}, facts()).commands);
      expect(plan.patch).toBeUndefined();
    });

    it('keeps files off disk when only some folders are', () => {
      expect(planned(some([1]), { sparse: true }, byLines).commands.at(-2)).toBe('git read-tree -m -u HEAD');
      expect(planned(some([1]), {}, byLines).commands.join()).not.toContain('read-tree');
    });

    it('refuses what doesn’t fit the commit', () => {
      expect(problem(some([0, 7]), {}, byLines)).toContain('Choose at least one line');
      expect(problem(some([1]), {}, facts())).toContain('aren’t in this commit');
      expect(problem({ ...some([1]), paths: ['b'] }, {}, byLines)).toContain('aren’t in the first commit');
      const unreadable = new Map([['a', { ok: false as const, reason: 'Not text.' }]]);
      expect(problem(some([1]), {}, { ...byLines, splitLines: unreadable })).toBe('Not text.');
    });
  });

  it('has a limit', () => {
    const range = Array.from({ length: 201 }, () => commit());
    expect(problem(split(), {}, { ...facts(), range })).toBe('That commit is too far back.');
    expect(problem(split())).toBe('That commit wasn’t found.');
    expect(problem(split(), { inProgress: 'rebase' }, facts())).toBe('A rebase is in progress.');
  });
});

describe('pushing all tags', () => {
  it('works during a merge or a search', () => {
    const refs = [local('main'), tag('v1'), tag('v2')];
    const { commands, plan } = planned({ type: 'pushAllTags' }, { refs, inProgress: 'merge' });
    expect(commands).toEqual(['git push origin --tags']);
    expect(plan).toMatchObject({ files: { paths: ['v1', 'v2'] }, confirmLabel: 'Push 2 tags', undo: { available: false } });
  });

  it('finds the names of tags that weren’t accepted', () => {
    const output = 'To ../x\n * [new tag]         a -> a\n ! [rejected]        v/1 -> v/1 (already exists)\n ! [rejected] b -> b (already exists)\nerror: x';
    expect(rejectedTags(output)).toEqual(['v/1', 'b']);
    expect(rejectedTags('')).toEqual([]);
  });
});

describe('paths', () => {
  it('include both names of a rename, but not the source of a copy', () => {
    expect(touchedPaths([file('b', 'renamed', 'a'), file('d', 'copied', 'c'), file('b')])).toEqual(['a', 'b', 'd']);
  });

  it('fit into one command up to a limit', () => {
    expect(fitsOneCommand(['a'.repeat(19_000)])).toBe(true);
    expect(fitsOneCommand(['a'.repeat(19_000), 'b'.repeat(1_000)])).toBe(false);
  });

  it('clash when one side has a file where the other has a folder', async () => {
    expect(replacement(['a/b/c'], ['a/b'])).toEqual(['a/b', 'a/b/c']);
    expect(replacement(['a'], ['x', 'a/b'])).toEqual(['a', 'a/b']);
    expect(replacement(['a/b'], ['a/c', 'ab', 'a/b.txt'])).toBeNull();
    const path = fc.array(fc.constantFrom('a', 'b', 'c'), { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/'));
    await fc.assert(
      fc.property(fc.array(path), fc.array(path), (left, right) => {
        const clashes = left.some((a) => right.some((b) => a.startsWith(`${b}/`) || b.startsWith(`${a}/`)));
        expect(replacement(left, right) !== null).toBe(clashes);
      }),
    );
  });
});
