import { describe, expect, it } from 'vitest';
import type { PartFacts } from '../../src/core/git/part';
import type { PlanContext } from '../../src/core/operations/context';
import { planOperation } from '../../src/core/operations/planner';
import { type AlongFacts, canTakeAlong } from '../../src/core/operations/takeAlong';
import type { OperationRequest, RepoState } from '../../src/shared/types';
import { commit, context, local, OID, remote } from '../helpers/state';

type PickFiles = Extract<OperationRequest, { type: 'pickFiles' }>;

const part = (facts: Partial<PartFacts> = {}): PartFacts => ({
  id: 'patch',
  patch: Buffer.from('patch'),
  tooLarge: false,
  unknown: [],
  present: [],
  paths: ['a', 'b'],
  nested: [],
  edited: [],
  inTheWay: [],
  conflicts: [],
  stuck: [],
  ...facts,
});
const target = { ...commit({ oid: OID('b'), parents: [OID('c')], subject: 'Two things', author: 'Ada', email: 'ada@example.com', date: 1_600_000_000 }), inHead: true, containsHead: false };
const pick = (more: Partial<PickFiles> = {}): PickFiles => ({ type: 'pickFiles', commit: OID('b'), paths: ['a', 'b'], reverse: false, as: 'commit', message: 'Part', ...more });
const planPick = (request: PickFiles, facts: Partial<PartFacts> = {}, state: Partial<RepoState> = {}, others: Partial<PlanContext> = {}) =>
  planOperation(request, context(state, { target, part: part(facts), ...others }));
const steps = (planned: ReturnType<typeof planPick>) => (planned.ok ? planned.operation.plan.steps.map(({ args }) => args) : []);

describe('copying or reverting some files', () => {
  it('reads, applies and commits', () => {
    expect(steps(planPick(pick()))).toEqual([
      ['diff-tree', '-p', '--binary', '--find-renames', OID('c'), OID('b'), '--', 'a', 'b'],
      ['apply', '--3way', '--whitespace=nowarn', '-'],
      ['commit', '--quiet', '--no-verify', '--message', 'Part', '--author', 'Ada <ada@example.com>', '--date', '2020-09-13T12:26:40.000Z'],
    ]);
    expect(steps(planPick(pick({ reverse: true })))).toEqual([
      ['diff-tree', '-p', '--binary', '--find-renames', '-R', OID('c'), OID('b'), '--', 'a', 'b'],
      ['apply', '--3way', '--whitespace=nowarn', '-'],
      ['commit', '--quiet', '--no-verify', '--message', 'Part'],
    ]);
    expect(steps(planPick(pick({ as: 'changes', message: '' })))).toHaveLength(2);
  });

  it('compares the first commit of a project with nothing', () => {
    const [first] = steps(planPick(pick(), {}, {}, { target: { ...target, parents: [] } }));
    expect(first).toEqual(['diff-tree', '-p', '--binary', '--find-renames', '--root', '--no-commit-id', OID('b'), '--', 'a', 'b']);
  });

  it('plans again when the content or the prediction changes', () => {
    const print = (facts: Partial<PartFacts>) => {
      const planned = planPick(pick(), facts);
      return planned.ok && planned.operation.plan.fingerprint;
    };
    expect(print({})).toBe(print({}));
    expect(new Set([print({}), print({ id: 'other' }), print({ conflicts: ['a'] }), print({ present: ['a'] })]).size).toBe(4);
  });

  it.each<[string, Partial<PickFiles>, Partial<PartFacts>, Partial<RepoState>, RegExp]>([
    ['nothing chosen', { paths: [] }, {}, {}, /^Choose the files to copy\.$/],
    ['nothing chosen to revert', { paths: [], reverse: true }, {}, {}, /^Choose the files to revert\.$/],
    ['other files', {}, { unknown: ['x'] }, {}, /aren’t in this commit/],
    ['conflicts', {}, {}, { conflicted: [{ path: 'x', kind: 'conflicted' }] }, /still have conflicts/],
    ['nothing to do', { paths: ['a'] }, { paths: [], present: ['a'] }, {}, /^You already have the changes in this file\.$/],
    ['nothing to take back', { reverse: true }, { paths: [], present: ['a', 'b'] }, {}, /^The changes in these files are already gone\.$/],
    ['a repository inside', {}, { nested: ['a'] }, {}, /^a is a repository of its own\.$/],
    ['repositories inside', {}, { nested: ['a', 'b'] }, {}, /^a, b are repositories of their own\.$/],
    ['edits', {}, { edited: ['a'] }, {}, /^You have changes in a that aren’t staged\.$/],
    ['staged changes', {}, {}, { staged: [{ path: 'x', kind: 'modified' }] }, /staged changes/],
    ['too much', {}, { tooLarge: true }, {}, /too large/],
    ['too many', {}, { paths: Array.from({ length: 3000 }, (_, index) => `some/long/name/${index}`) }, {}, /too many files/],
    ['files in the way', {}, { inTheWay: ['1', '2', '3', '4', '5', '6', '7'] }, {}, /^You already have 1, 2, 3, 4, 5 and 2 more, which/],
    ['a file that’s too different', {}, { stuck: ['a'] }, {}, /^a is too different here/],
    ['files that are too different', { reverse: true }, { stuck: ['a', 'b'] }, {}, /^a, b are too different here .* can’t revert/],
    ['no message', { message: ' \n' }, {}, {}, /^Write a commit message first\.$/],
  ])('refuses %s', (_name, request, facts, state, problem) => {
    expect(planPick(pick(request), facts, state)).toMatchObject({ ok: false, problem: expect.stringMatching(problem) });
  });

  it('needs a commit here, one there, and its history', () => {
    const cutOff = new Set([OID('b')]);
    expect(planPick(pick(), {}, { head: { ...context().state.head, oid: null } })).toMatchObject({ ok: false, problem: 'Make your first commit before copying from one.' });
    expect(planPick(pick(), {}, {}, { target: null })).toMatchObject({ ok: false, problem: 'That commit wasn’t found.' });
    expect(planPick(pick(), {}, {}, { cutOff })).toMatchObject({ ok: false, problem: expect.stringContaining('oldest commit in this copy') });
    expect(planPick(pick({ reverse: true }), {}, {}, { target: { ...target, inHead: false } })).toMatchObject({ ok: false });
    expect(planPick(pick(), {}, { inProgress: 'merge' })).toMatchObject({ ok: false });
  });
});

describe('taking changes along', () => {
  const along: AlongFacts = { files: ['a'], conflicts: null };
  const refs = [local('main'), local('topic', { oid: OID('b') }), remote('origin/topic')];
  const plan = (request: OperationRequest, facts: Partial<AlongFacts> | null, state: Partial<RepoState> = {}, others: Partial<PlanContext> = {}) =>
    planOperation(request as PickFiles, context({ refs, ...state }, { target: { ...target, inHead: false }, along: facts && { ...along, ...facts }, ...others }));
  const switching: OperationRequest = { type: 'switchBranch', branch: 'topic' };

  it('puts the changes aside first and brings them back last', () => {
    const planned = plan(switching, {});
    expect(steps(planned)).toEqual([
      ['stash', 'push', '--message', 'Put aside for: Switch to topic'],
      ['switch', 'topic'],
      ['stash', 'pop', '--index'],
    ]);
    expect(planned).toMatchObject({ ok: true, operation: { aside: 'new', plan: { risk: 'caution' } } });
    expect(steps(plan(switching, null))).toEqual([['switch', 'topic']]);
  });

  it('names where the changes overlap, when that’s known', () => {
    const warnings = (conflicts: string[] | null) => {
      const planned = plan(switching, { conflicts });
      return planned.ok ? planned.operation.plan.warnings : [];
    };
    expect(warnings(null)).toHaveLength(1);
    expect(warnings([])).toHaveLength(1);
    expect(warnings(['a'])[1]).toBe('Your changes overlap with the new version in 1 file: a. You’ll choose what to keep.');
  });

  it('is a different plan when the files are different', () => {
    const print = (facts: Partial<AlongFacts> | null) => {
      const planned = plan(switching, facts);
      return planned.ok && planned.operation.plan.fingerprint;
    };
    expect(new Set([print(null), print({}), print({ files: ['b'] }), print({ conflicts: ['a'] })]).size).toBe(4);
  });

  it('brings changes back when what was in progress ends, but not while a commit gets edited', () => {
    const state = { inProgress: 'rebase' as const, aside: true };
    expect(steps(plan({ type: 'abort' }, null, state)).at(-1)).toEqual(['stash', 'pop', '--index']);
    expect(steps(plan({ type: 'abort' }, null, { inProgress: 'rebase' })).at(-1)).toEqual(['rebase', '--abort']);
    const waiting = plan({ type: 'abort' }, null, state);
    expect(waiting).toMatchObject({ ok: true, operation: { aside: 'waiting', plan: { summary: expect.stringMatching(/Then it brings back the changes you had before\.$/) } } });
  });

  it('never mixes changes with those of a squash', () => {
    expect(canTakeAlong({ type: 'merge', source: 'x', strategy: 'squash' })).toBe(false);
    expect(canTakeAlong({ type: 'merge', source: 'x', strategy: 'auto' })).toBe(true);
    expect(canTakeAlong({ type: 'push', force: false })).toBe(false);
    const edit = (action: 'pick' | 'edit') => ({ type: 'rebase' as const, base: null, items: [{ commit: 'a'.repeat(40), action }] });
    expect(canTakeAlong(edit('pick'))).toBe(true);
    expect(canTakeAlong(edit('edit'))).toBe(false);
  });
});
