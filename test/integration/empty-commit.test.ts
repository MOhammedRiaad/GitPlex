import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const commit = (more: Partial<Extract<OperationRequest, { type: 'commit' }>> = {}): OperationRequest => ({
  type: 'commit',
  message: 'Build again ü “x”',
  amend: false,
  all: false,
  empty: true,
  ...more,
});
const head = (test: TestRepo) => test.git('rev-parse', 'HEAD');
const problem = async (test: TestRepo, request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? null : planned.problem;
};

describe('a commit without changes', () => {
  it('adds a commit with the same files, and undo and redo work, also with unstaged changes', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'edited\n');
    await test.write('-new file.txt', 'x\n');
    const [before, tree, status] = [await head(test), await test.git('rev-parse', 'HEAD^{tree}'), await test.git('status', '--porcelain')];
    const planned = await test.plan(commit({ all: true }));
    expect(planned.ok && planned.plan.steps.map((step) => step.command)).toEqual([expect.stringMatching(/^git commit --allow-empty --message /)]);
    await test.performOk(commit({ all: true }));
    const made = await head(test);
    expect(await test.git('rev-parse', 'HEAD~1')).toBe(before);
    expect(await test.git('rev-parse', 'HEAD^{tree}')).toBe(tree);
    expect(await test.git('status', '--porcelain')).toBe(status);
    await test.performOk({ type: 'undo' });
    expect(await head(test)).toBe(before);
    expect(await test.git('status', '--porcelain')).toBe(status);
    await test.performOk({ type: 'redo' });
    expect(await head(test)).toBe(made);
  });

  it('works on a detached HEAD', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '--detach');
    await test.performOk(commit());
    await test.performOk({ type: 'undo' });
  });

  it('isn’t possible with staged changes, without a commit, a message, or while something is under way', async () => {
    const test = await TestRepo.create();
    expect(await problem(test, commit({ message: ' ' }))).toBe('Write a commit message first.');
    expect(await problem(test, commit({ amend: true }))).toContain('new one');
    await test.write('a', 'a\n');
    await test.git('add', 'a');
    expect(await problem(test, commit())).toBe('You have staged changes.');
    const empty = await TestRepo.create({ commit: false });
    expect(await problem(empty, commit())).toBe('This project has no commits yet.');
    const merging = await TestRepo.create();
    await merging.makeConflict();
    await merging.git('merge', 'other').catch(() => '');
    await merging.write('shared.txt', 'ours\n');
    await merging.git('add', 'shared.txt');
    expect(await problem(merging, commit())).toBe('A merge is in progress.');
  });

  it('leaves the ordinary commit refusing when nothing is staged', async () => {
    const test = await TestRepo.create();
    expect(await problem(test, commit({ empty: false }))).toBe('There’s nothing to commit.');
    expect(await problem(test, commit({ empty: undefined }))).toBe('There’s nothing to commit.');
  });
});
