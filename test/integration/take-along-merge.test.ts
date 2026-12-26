import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

let test: TestRepo;

const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const text = (first = 'one', last = 'nine') => [first, ...LINES.slice(1, -1), last, ''].join('\n');
const merge = (strategy: 'auto' | 'no-ff' | 'ff-only' | 'rebase' | 'squash' = 'auto'): OperationRequest => ({ type: 'merge', source: 'other', strategy });
const names = async (...args: string[]) => (await test.git('diff', '--name-only', ...args)).split('\n').filter(Boolean);
const commands = async (request: OperationRequest) => {
  const planned = await test.plan(request);
  if (!planned.ok) throw new Error(planned.problem);
  return planned.plan.steps.map(({ args }) => args.slice(0, 2).join(' '));
};

/** “other” changes the first line of a file, and there’s a file that nobody else touches. */
beforeEach(async () => {
  test = await TestRepo.create();
  await test.commitFile('mine.txt', 'mine\n');
  await test.commitFile('shared.txt', text());
  await test.git('switch', '--quiet', '--create', 'other');
  await test.commitFile('shared.txt', text('theirs'));
  await test.git('switch', '--quiet', 'main');
});

describe('merging with changes in the way', () => {
  it('takes them along when the branch only moves forward', async () => {
    await test.write('shared.txt', text('one', 'my end'));
    for (const strategy of ['auto', 'no-ff', 'ff-only', 'rebase'] as const) {
      const before = await test.fingerprint();
      await test.performOk(merge(strategy));
      expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
      expect(await names()).toEqual(['shared.txt']);
      await test.performOk({ type: 'undo' });
      expect(await test.fingerprint()).toBe(before);
    }
    // That one ends with staged changes, so Git’s own answer stands.
    expect(await commands(merge('squash'))).toEqual(['merge --squash']);
  });

  it('takes along anything staged, which Git doesn’t merge with', async () => {
    await test.commitFile('own.txt', 'own\n');
    await test.write('mine.txt', 'edited\n');
    expect(await commands(merge())).toEqual(['merge --no-edit']);
    await test.git('add', 'mine.txt');
    expect(await commands(merge())).toEqual(['stash push', 'merge --no-edit', 'stash pop']);
    await test.performOk(merge());
    expect(await names('--cached')).toEqual(['mine.txt']);
    expect(await test.git('rev-list', '--count', '--merges', 'HEAD')).toBe('1');
  });

  describe('that stops at a conflict', () => {
    let before: string;
    beforeEach(async () => {
      await test.commitFile('shared.txt', text('ours'));
      await test.write('shared.txt', text('ours', 'my end'));
      await test.write('mine.txt', 'staged\n');
      await test.git('add', 'mine.txt');
      before = await test.fingerprint();
    });

    it.each(['auto', 'rebase'] as const)('keeps them aside until it’s finished (%s)', async (strategy) => {
      expect(await test.perform(merge(strategy))).toEqual({
        status: 'conflicts',
        message: 'Some files changed in both places. Choose what to keep in each one. Your other changes come back when you finish or abort.',
        files: ['shared.txt'],
      });
      expect(await test.service.state()).toMatchObject({ aside: true, stashes: [{ name: expect.stringMatching(/^Put aside for: /) }] });
      expect(await test.read('mine.txt')).toBe('mine\n');
      await test.performOk({ type: 'resolve', paths: ['shared.txt'], side: 'theirs' });
      expect((await commands({ type: 'continue' })).at(-1)).toBe('stash pop');
      expect((await test.plan({ type: 'continue' }))).toMatchObject({ needsConfirm: false, plan: { summary: expect.stringContaining('brings back the changes you had before') } });
      await test.performOk({ type: 'continue' });
      const state = await test.service.state();
      expect(state).toMatchObject({ inProgress: null, stashes: [] });
      expect(state.aside).toBeUndefined();
      expect(await test.read('shared.txt')).toBe(text(strategy === 'auto' ? 'theirs' : 'ours', 'my end'));
      expect(await names('--cached')).toEqual(['mine.txt']);
      // The start, the choices and the end are one action.
      await test.performOk({ type: 'undo' });
      expect(await test.fingerprint()).toBe(before);
    });

    it.each(['auto', 'rebase'] as const)('brings them back when it’s aborted (%s)', async (strategy) => {
      await test.perform(merge(strategy));
      await test.performOk({ type: 'abort' });
      expect(await test.fingerprint()).toBe(before);
    });

    it('brings them back after skipping the last commit', async () => {
      await test.perform(merge('rebase'));
      await test.performOk({ type: 'skip' });
      expect(await test.git('rev-parse', 'HEAD')).toBe(await test.git('rev-parse', 'other'));
      expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
      expect(await names('--cached')).toEqual(['mine.txt']);
    });

    it('brings them back after a commit that ends the merge', async () => {
      await test.perform(merge());
      await test.performOk({ type: 'resolve', paths: ['shared.txt'], side: 'ours' });
      await test.performOk({ type: 'commit', message: 'Merged', amend: false, all: false });
      expect(await test.git('log', '-1', '--format=%s')).toBe('Merged');
      expect(await test.read('shared.txt')).toBe(text('ours', 'my end'));
      expect(await names('--cached')).toEqual(['mine.txt']);
    });

    it('is undone in the middle too', async () => {
      await test.perform(merge());
      await test.performOk({ type: 'undo' });
      expect(await test.fingerprint()).toBe(before);
    });

    it('leaves them in the list when someone finishes in a terminal', async () => {
      await test.perform(merge());
      await test.git('merge', '--abort');
      const state = await test.service.state();
      expect(state.aside).toBeUndefined();
      await test.performOk({ type: 'applyStash', stash: state.stashes[0]!.oid, keep: false });
      expect(await test.read('shared.txt')).toBe(text('ours', 'my end'));
      // An old note doesn’t matter for the next one.
      await test.git('checkout', '--quiet', 'HEAD', '--', '.');
      await test.git('switch', '--quiet', '--create', 'late', 'other');
      await test.git('switch', '--quiet', 'main');
      await test.perform({ type: 'merge', source: 'late', strategy: 'auto' });
      expect((await test.service.state()).aside).toBeUndefined();
      expect(await commands({ type: 'abort' })).toEqual(['merge --abort']);
    });

    it('doesn’t look for them when the user already took them out', async () => {
      await test.perform(merge());
      await test.performOk({ type: 'dropStash', stash: (await test.service.state()).stashes[0]!.oid }).catch(() => test.git('stash', 'drop', '--quiet'));
      expect((await test.service.state()).aside).toBeUndefined();
      expect(await commands({ type: 'abort' })).toEqual(['merge --abort']);
    });

    it('stays aside when other edits are in the way at the end', async () => {
      await test.perform(merge());
      await test.performOk({ type: 'resolve', paths: ['shared.txt'], side: 'ours' });
      await test.write('mine.txt', 'edited in the meantime\n');
      const result = await test.perform({ type: 'continue' });
      expect(result).toMatchObject({ status: 'failed', message: expect.stringContaining('still put aside'), suggestion: expect.stringContaining('“Stashes”') });
      expect(await test.read('mine.txt')).toBe('edited in the meantime\n');
      expect((await test.service.state()).stashes).toHaveLength(1);
    });
  });
});

