import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const merge = (prefer?: 'ours' | 'theirs', strategy: 'auto' | 'squash' | 'rebase' = 'auto') => ({
  type: 'merge' as const,
  source: 'other',
  strategy,
  ...(prefer ? { prefer } : {}),
});

async function conflicting(): Promise<TestRepo> {
  const test = await TestRepo.create();
  await test.commitFile('shared.txt', '1\n2\n3\n4\n5\n6\n7\n', 'Base');
  await test.git('switch', '--quiet', '-c', 'other');
  await test.commitFile('shared.txt', '1 theirs\n2\n3\n4\n5\n6\n7 theirs\n', 'Theirs');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile('shared.txt', '1 ours\n2\n3\n4\n5\n6\n7\n', 'Ours');
  return test;
}

describe('merging with one side that wins', () => {
  it('only decides where both changed the same lines', async () => {
    const test = await conflicting();
    await roundTrip(test, merge('ours'));
    expect(await test.read('shared.txt')).toBe('1 ours\n2\n3\n4\n5\n6\n7 theirs\n');
    await test.performOk({ type: 'undo' });
    await test.performOk(merge('theirs'));
    expect(await test.read('shared.txt')).toBe('1 theirs\n2\n3\n4\n5\n6\n7 theirs\n');
    expect((await test.git('log', '-1', '--format=%P')).split(' ')).toHaveLength(2);
  });

  it('works for a squash too, and asks without it', async () => {
    const test = await conflicting();
    await test.performOk(merge('theirs', 'squash'));
    expect(await test.git('show', ':shared.txt')).toBe('1 theirs\n2\n3\n4\n5\n6\n7 theirs');
    await test.performOk({ type: 'undo' });
    expect(await test.perform(merge())).toMatchObject({ status: 'conflicts' });
  });

  it('still asks when one side deleted the file', async () => {
    const test = await conflicting();
    await test.git('rm', '--quiet', 'shared.txt');
    await test.git('commit', '--quiet', '-m', 'Delete');
    expect(await test.perform(merge('ours'))).toMatchObject({ status: 'conflicts', files: ['shared.txt'] });
  });
});
