import { describe, expect, it } from 'vitest';
import { makeFork, updateFork } from '../helpers/fork';
import { TestRepo } from '../helpers/testRepo';

describe('updating a fork with something in the way', () => {
  it('takes uncommitted changes along, even when nobody knew they were in the way', async () => {
    const { mine, release, at } = await makeFork();
    const lines = Array.from({ length: 20 }, (_, index) => `${index}\n`);
    await release('long.txt', lines.join(''));
    await mine.performOk(updateFork());
    await mine.write('long.txt', [...lines, 'mine\n'].join(''));
    const newest = await release('long.txt', ['theirs\n', ...lines].join(''));
    const request = updateFork();
    const planned = await mine.plan(request);
    if (!planned.ok) throw new Error(planned.problem);
    const first = await mine.service.execute(request, planned.plan.fingerprint);
    expect(first).toMatchObject({ status: 'changed', plan: { steps: [{ args: ['stash', 'push', '--message', expect.any(String)] }, {}, {}, {}, {}] } });
    if (first.status !== 'changed') return;
    expect(await mine.service.execute(request, first.plan.fingerprint)).toMatchObject({ status: 'done' });
    expect(await at(mine)).toBe(newest);
    expect(await mine.read('long.txt')).toBe(['theirs\n', ...lines, 'mine\n'].join(''));
  });

  it.each([true, false])('stops at commits of your own and changes nothing (current branch: %s)', async (current) => {
    const { mine, fork, release, at } = await makeFork();
    const [own, before] = [await mine.commitFile('own.txt', 'own\n'), await at(fork)];
    if (!current) await mine.git('switch', '--quiet', '--create', 'work');
    await release('new.txt');
    expect(await mine.perform(updateFork())).toMatchObject({ status: 'failed', message: expect.stringContaining('commits that the original project doesn’t') as string, suggestion: expect.stringContaining('new branch') as string });
    expect([await at(mine), await at(fork)]).toEqual([own, before]);
    expect(await mine.plan(updateFork())).toMatchObject({ plan: { risk: 'caution', warnings: [expect.stringContaining('has 1 commit that')] } });
  });

  it('says that only the last part didn’t work', async () => {
    const { mine, fork, release, at } = await makeFork();
    const other = await TestRepo.clone(fork);
    await other.commitFile('only-in-fork.txt', 'x\n');
    await other.git('push', '--quiet');
    const newest = await release('new.txt');
    expect(await mine.perform(updateFork())).toMatchObject({
      status: 'failed',
      message: '“main” is up to date on this computer, but it didn’t get to your fork. The fork has commits that the original project doesn’t.',
      suggestion: expect.stringContaining('force push') as string,
    });
    expect(await at(mine)).toBe(newest);
    expect((await mine.service.state()).undo?.label).toBe('Update main from upstream');
    await mine.git('remote', 'set-url', 'origin', `${fork.root}-gone`);
    await release('newer.txt');
    expect(await mine.perform(updateFork())).toMatchObject({ status: 'failed', message: expect.stringMatching(/^“main” is up to date on this computer, but it didn’t get to your fork\. ./) as string });
  });
});
