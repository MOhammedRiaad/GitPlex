import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

let test: TestRepo;

const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const text = (first = 'one', last = 'nine') => [first, ...LINES.slice(1, -1), last, ''].join('\n');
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

describe('pulling with changes in the way', () => {
  let other: TestRepo;
  beforeEach(async () => {
    const { local, remote } = await TestRepo.withRemote();
    test = local;
    await test.commitFile('shared.txt', text());
    await test.commitFile('mine.txt', 'mine\n');
    await test.git('push', '--quiet');
    other = await TestRepo.clone(remote);
    await other.commitFile('shared.txt', text('theirs'));
    await other.git('push', '--quiet');
    await test.write('shared.txt', text('one', 'my end'));
  });

  it('offers it when new commits turn out to be in the way', async () => {
    const before = await test.fingerprint();
    const request: OperationRequest = { type: 'pull', strategy: 'merge' };
    // Nobody knows about them yet.
    expect(await commands(request)).toEqual(['pull --no-rebase']);
    const result = await test.perform(request);
    if (result.status !== 'changed') throw new Error(JSON.stringify(result));
    expect(result.plan.steps.map(({ args }) => args[0])).toEqual(['stash', 'pull', 'stash']);
    expect(await test.read('shared.txt')).toBe(text('one', 'my end'));
    expect(await test.service.execute(request, result.plan.fingerprint)).toMatchObject({ status: 'done', undoable: true });
    expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
    await test.performOk({ type: 'undo' });
    expect((await test.fingerprint()).replace(/# branch\.ab .*/, '')).toBe(before.replace(/# branch\.ab .*/, ''));
  });

  it('always does for a rebase, which never starts with changes', async () => {
    await test.git('stash', '--quiet');
    await test.commitFile('own.txt', 'own\n');
    await test.git('stash', 'pop', '--quiet');
    await test.performOk({ type: 'pull', strategy: 'rebase' });
    expect(await test.git('log', '-2', '--format=%s')).toBe('Change own.txt\nChange shared.txt');
    expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
    expect((await test.service.state()).stashes).toEqual([]);
  });

  it('puts everything back when the remote can’t be reached', async () => {
    await test.git('remote', 'set-url', 'origin', `${test.root}-gone`);
    const before = await test.fingerprint();
    expect(await test.perform({ type: 'pull', strategy: 'rebase' })).toMatchObject({ status: 'failed' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('puts everything back when it’s cancelled', async () => {
    const before = await test.fingerprint();
    const request: OperationRequest = { type: 'pull', strategy: 'rebase' };
    const planned = await test.plan(request);
    if (!planned.ok) throw new Error(planned.problem);
    const cancel = new AbortController();
    const { run } = test.repo;
    test.repo.run = (args, options) => {
      if (args[0] === 'pull') cancel.abort();
      return run.call(test.repo, args, options);
    };
    expect(await test.service.execute(request, planned.plan.fingerprint, cancel.signal)).toMatchObject({ status: 'failed' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('works for a pull request', async () => {
    await other.git('push', '--quiet', 'origin', 'HEAD:refs/pull/7/head');
    const before = await test.fingerprint();
    await test.performOk({ type: 'getPullRequest', which: '7' });
    expect(await test.git('branch', '--show-current')).toBe('pr-7');
    expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    expect(await test.perform({ type: 'getPullRequest', which: '8' })).toMatchObject({ status: 'failed', message: 'The remote has nothing with that number.' });
    expect(await test.fingerprint()).toBe(before);
  });
});

