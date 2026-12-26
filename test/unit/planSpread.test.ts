import { describe, expect, it } from 'vitest';
import type { SpreadFacts } from '../../src/core/git/spread';
import { planOperation } from '../../src/core/operations/planner';
import type { RepoState } from '../../src/shared/types';
import { commit, context, local, OID } from '../helpers/state';

const staged: RepoState['staged'] = [{ path: 'a.txt', kind: 'modified' }];
const [one, two] = [commit({ oid: OID('1'), subject: 'One' }), commit({ oid: OID('2'), subject: '' })];
const facts = (more: Partial<SpreadFacts> = {}): SpreadFacts => ({
  candidates: 3,
  groups: [
    { commit: two, files: [{ path: 'a.txt', blocks: [{ at: 1, removed: ['a\n'], added: ['b\n'] }] }] },
    { commit: one, files: [{ path: 'a.txt', blocks: [{ at: 9, removed: [], added: Array.from({ length: 60 }, (_, index) => `${index}\n`) }] }] },
  ],
  left: [],
  rebuild: { commits: [{ oid: OID('1'), files: [] }, { oid: OID('2'), files: [] }] },
  published: false,
  id: 'x',
  ...more,
});
const plan = (more: object = {}, spread: SpreadFacts | null = facts(), state: Partial<RepoState> = {}) => {
  const result = planOperation({ type: 'spreadChanges', pushed: false, ...more }, context({ staged, ...state }, { spread }));
  return result.ok ? { ...result.operation.plan, doneMessage: result.operation.doneMessage } : result;
};

describe('spreading changes over commits', () => {
  it('says what goes where', () => {
    const result = plan();
    expect(result).toMatchObject({ warnings: [], undo: { available: true }, doneMessage: 'Added your changes to 2 commits.' });
    if (!('groups' in result)) throw new Error('No groups');
    expect(result.groups!.items[0]).toEqual({ title: '(no message)', detail: 'a.txt', lines: ['a.txt', '-a', '+b'] });
    expect(result.groups!.items[1]!.lines).toHaveLength(41);
    expect(result.groups!.items[1]!.lines.at(-1)).toBe('and 21 more lines');
    expect(result.steps.map(({ command }) => command)).toEqual([expect.stringContaining('git fast-import'), expect.stringContaining('git update-ref')]);
  });

  it('counts one commit', () => {
    const own = facts();
    expect(plan({}, { ...own, groups: [own.groups[0]!], rebuild: { commits: [own.rebuild.commits[1]!] } })).toMatchObject({
      summary: expect.stringContaining('1 commit gets changes, and Git builds it again'),
    });
  });

  it('warns about what stays and what others have', () => {
    expect(plan({}, facts({ left: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], published: true }))).toMatchObject({
      warnings: [expect.stringContaining('stay staged: a, b, c, d, e and 2 more.'), expect.stringMatching(/remote|others/i)],
      doneMessage: expect.stringContaining('The rest is still staged.'),
    });
  });

  it('takes branches along when asked to', () => {
    const refs = [local('main', { isHead: true, oid: OID('2') }), local('part', { oid: OID('1') })];
    expect(plan({}, facts(), { refs })).toMatchObject({ stacked: ['part'], warnings: [expect.stringContaining('part')] });
    expect(plan({ along: true }, facts(), { refs })).toMatchObject({ stacked: ['part'], warnings: [] });
  });

  it.each([
    ['nothing is staged', {}, facts(), { staged: [] }, 'Nothing is staged.'],
    ['there’s no commit', {}, null, {}, 'There are no commits yet.'],
    ['a file has conflicts', {}, facts(), { conflicted: [{ path: 'a', kind: 'conflicted' }] }, 'conflicts'],
    ['everything is on a remote', {}, facts({ candidates: 0 }), {}, 'already on a remote'],
    ['there are only merges', { pushed: true }, facts({ candidates: 0 }), {}, 'Merges and what’s before them can’t'],
    ['nothing fits', {}, facts({ groups: [] }), {}, 'None of these changes'],
  ])('refuses when %s', (_, more, spread, state, problem) => {
    expect(plan(more, spread, state as Partial<RepoState>)).toMatchObject({ ok: false, problem: expect.stringContaining(problem) });
  });
});
