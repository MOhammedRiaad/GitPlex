import { describe, expect, it } from 'vitest';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import type { BisectState, OperationRequest } from '../../src/shared/types';
import { commit, context, OID } from '../helpers/state';

const search: BisectState = {
  start: 'main',
  terms: { bad: 'bad', good: 'good' },
  bad: OID('a'),
  good: [OID('9')],
  skipped: [],
  current: commit({ oid: OID('5'), subject: 'Middle' }),
  suspects: 7,
  checksLeft: 3,
  result: null,
};
const target = { ...commit({ oid: OID('9'), subject: 'Old' }), inHead: true, containsHead: false };
const suspects = (total: number) => ({ items: [commit()], total });

function accepted(request: PlannableRequest, ctx: PlanContext) {
  const planned = planOperation(request, ctx);
  if (!planned.ok) throw new Error(`Refused: ${planned.problem}`);
  return planned.operation;
}
const problem = (request: PlannableRequest, ctx: PlanContext) => {
  const planned = planOperation(request, ctx);
  return planned.ok ? null : planned.problem;
};

describe('starting a search', () => {
  const start = { type: 'bisectStart', good: 'v1' } as const;

  it('names the answer itself where Git would end the search at once', () => {
    const only = { target, outgoing: suspects(1) };
    expect(accepted(start, context({}, { ...only, gitVersion: [2, 30, 0] })).plan.summary).toContain('Only one commit');
    const planned = planOperation(start, context({}, { ...only, gitVersion: [2, 29, 9] }));
    expect(planned).toMatchObject({ ok: false, problem: expect.stringContaining('the only commit since that version') });
  });

  it('names both versions exactly, and says how long it takes', () => {
    const { plan } = accepted(start, context({}, { target, outgoing: suspects(100) }));
    expect(plan.steps[0]!.command).toBe(`git bisect start ${OID('a')} ${OID('9')}`);
    expect(plan.summary).toContain('about 7 checks');
    expect(plan).toMatchObject({ risk: 'safe', warnings: [], undo: { available: true } });
    expect(accepted(start, context({}, { target, outgoing: suspects(2) })).plan.summary).toContain('about 1 check ');
  });

  it('warns about uncommitted changes', () => {
    const ctx = context({ unstaged: [{ path: 'a', kind: 'modified' }] }, { target, outgoing: suspects(3) });
    expect(accepted(start, ctx).plan).toMatchObject({ risk: 'caution', warnings: [expect.stringContaining('stash')] });
  });

  it.each([
    ['no version', { ...start, good: ' ' }, {}, /Enter a version/],
    ['an unknown version', start, {}, /named “v1”/],
    ['the current version', start, { target: { ...target, oid: OID('a') } }, /version you have now/],
    ['a version from elsewhere', start, { target: { ...target, inHead: false } }, /isn’t part of the history/],
  ])('refuses %s', (_, request, facts, message) => {
    expect(problem(request, context({}, facts))).toMatch(message);
  });
});

describe('answering', () => {
  const mark = (answer: 'good' | 'bad' | 'skip') => ({ type: 'bisectMark', answer }) as const;

  it.each([
    ['good', 'git bisect good', '“Middle” works'],
    ['bad', 'git bisect bad', '“Middle” is broken'],
    ['skip', 'git bisect skip', '“Middle” can’t be tested'],
  ] as const)('%s never needs a preview, and can be undone', (answer, command, label) => {
    const operation = accepted(mark(answer), context({ bisect: search }));
    expect(operation.plan).toMatchObject({ risk: 'routine', steps: [{ command }], undo: { available: true } });
    expect(operation).toMatchObject({ label, okCodes: [0, 2], restorePoint: true });
  });

  it('uses the words the search was started with', () => {
    const bisect = { ...search, terms: { bad: 'slow', good: 'fast' } };
    expect(accepted(mark('good'), context({ bisect })).plan.steps[0]!.command).toBe('git bisect fast');
  });

  it('refuses when there’s nothing to answer', () => {
    expect(problem(mark('good'), context())).toBe('No search is going on.');
    expect(problem(mark('good'), context({ bisect: { ...search, result: [commit()] } }))).toBe('The search is finished.');
    for (const known of [{ bad: OID('5') }, { good: [OID('5')] }, { skipped: [OID('5')] }]) {
      expect(problem(mark('bad'), context({ bisect: { ...search, ...known } }))).toMatch(/already answered/);
    }
  });

  it('goes back to the branch, or to a commit when there was none', () => {
    expect(accepted({ type: 'bisectReset' }, context({ bisect: search })).doneMessage).toBe('Back on main.');
    const detached = context({ bisect: { ...search, start: OID('c') } });
    expect(accepted({ type: 'bisectReset' }, detached).doneMessage).toBe('Back on ccccccc.');
    expect(problem({ type: 'bisectReset' }, context())).toBe('No search is going on.');
  });
});

describe('other actions during a search', () => {
  it.each<[OperationRequest['type'], PlannableRequest]>([
    ['commit', { type: 'commit', message: 'x', amend: false, all: true }],
    ['merge', { type: 'merge', source: 'feature', strategy: 'auto' }],
    ['switchBranch', { type: 'switchBranch', branch: 'feature' }],
    ['deleteBranch', { type: 'deleteBranch', branch: 'feature', force: false }],
    ['pull', { type: 'pull', strategy: 'merge' }],
    ['createBranch', { type: 'createBranch', name: 'x', checkout: true }],
  ])('blocks %s', (_, request) => {
    expect(problem(request, context({ bisect: search }))).toMatch(/looking for the commit/);
  });

  it('allows what leaves the search alone', () => {
    const state = { bisect: search, unstaged: [{ path: 'a', kind: 'modified' as const }] };
    accepted({ type: 'stage', paths: ['a'] }, context(state));
    accepted({ type: 'fetch', prune: false }, context(state));
    accepted({ type: 'createBranch', name: 'x', checkout: false }, context(state));
  });
});
