import { describe, expect, it } from 'vitest';
import { readStack, type TodoLine, toRun, toShow, withBranches } from '../../src/core/operations/stacked';
import type { Ref, RepoState } from '../../src/shared/types';
import { local, OID, remote, repoState, tag } from '../helpers/state';

const NEW = [2, 38, 0] as const;
const names = (refs: Ref[]) => refs.map(({ name }) => name);
const state = (refs: Ref[], extra: Partial<RepoState> = {}) => repoState({ refs: [local('main', { oid: OID('a') }), ...refs], ...extra });
const commits = new Set([OID('a'), OID('b')]);

describe('branches that can come along', () => {
  it('are local ones on commits that change, but not the one you’re on', () => {
    const refs = [local('one', { oid: OID('b') }), local('elsewhere', { oid: OID('c') }), remote('origin/one', { oid: OID('b') }), { ...tag('v1'), oid: OID('b') }];
    const { stacked, moving, warnings } = readStack({ state: state(refs), gitVersion: NEW }, commits);
    expect(stacked).toEqual(['one']);
    expect(moving).toEqual([]);
    expect(warnings).toEqual(['“one” and “v1” keep the old commits.']);
  });

  it('move when asked, and only the others are left behind', () => {
    const { moving, warnings } = readStack({ state: state([local('one', { oid: OID('b') }), { ...tag('v1'), oid: OID('b') }]), gitVersion: NEW }, commits, true);
    expect(names(moving)).toEqual(['one']);
    expect(warnings).toEqual(['“v1” keeps the old commits.']);
  });

  it('stay with an older Git, which can’t do it', () => {
    const { stacked, moving, warnings } = readStack({ state: state([local('one', { oid: OID('b') })]), gitVersion: [2, 37, 9] }, commits, true);
    expect([stacked, moving]).toEqual([[], []]);
    expect(warnings).toEqual(['“one” keeps the old commits.']);
  });

  it('come with a warning when they’re on a remote', () => {
    const pushed = (name: string): Ref => ({ ...local(name, { oid: OID('b') }), upstream: `origin/${name}` });
    const one = readStack({ state: state([pushed('one')]), gitVersion: NEW }, commits, true);
    expect(one.warnings).toEqual(['“one” is on a remote too, so you may have to force push it afterwards.']);
    const two = readStack({ state: state([pushed('one'), pushed('two')]), gitVersion: NEW }, commits, true);
    expect(two.warnings).toEqual(['“one”, “two” are on a remote too, so you may have to force push them afterwards.']);
    expect(readStack({ state: state([{ ...pushed('one'), upstreamGone: true }]), gitVersion: NEW }, commits, true).warnings).toEqual([]);
  });
});

describe('the instructions for them', () => {
  const line = (commit: string, joins = false): TodoLine => ({ run: `${joins ? 'fixup' : 'pick'} ${commit}`, commit, joins });
  const moved = (lines: TodoLine[], branches: Record<string, string>, order = ['1', '2', '3', '4']) =>
    toRun(withBranches(lines, Object.entries(branches).map(([name, oid]) => ({ ...local(name), oid })), order)).map((text) => text.replace('update-ref refs/heads/', '> '));

  it('go after the last commit of each branch', () => {
    expect(moved(['1', '2', '3', '4'].map((commit) => line(commit)), { b: '2', c: '4', also: '2' })).toEqual(['pick 1', 'pick 2', '> b', '> also', 'pick 3', 'pick 4', '> c']);
  });

  it('wait for commits that get combined with it, and for commands about it', () => {
    expect(moved([line('1'), { run: 'exec x' }, line('2', true), line('3')], { b: '1' })).toEqual(['pick 1', 'exec x', 'fixup 2', '> b', 'pick 3']);
  });

  it('look past commits that go away', () => {
    const gone = (commit: string): TodoLine => ({ run: `drop ${commit}`, commit, drops: true });
    expect(moved([line('1'), gone('2'), line('3', true), line('4')], { b: '1' })).toEqual(['pick 1', 'drop 2', 'fixup 3', '> b', 'pick 4']);
    expect(moved([line('1'), gone('2'), line('3')], { b: '1' })).toEqual(['pick 1', '> b', 'drop 2', 'pick 3']);
  });

  it('follow the commits when their order changes', () => {
    expect(moved([line('3'), line('2'), line('1')], { b: '1', c: '2' })).toEqual(['pick 3', 'pick 2', 'pick 1', '> b', '> c']);
  });

  it('use the commit before it when the last one goes, and come first when all go', () => {
    expect(moved([line('1'), line('3')], { b: '2' })).toEqual(['pick 1', '> b', 'pick 3']);
    expect(moved([line('3'), line('4')], { b: '2' })).toEqual(['> b', 'pick 3', 'pick 4']);
  });

  it('are shown in words where there are some', () => {
    expect(toShow([{ run: 'pick 123', show: 'pick 1 Title' }, { run: 'exec x' }])).toEqual(['pick 1 Title', 'exec x']);
  });
});
