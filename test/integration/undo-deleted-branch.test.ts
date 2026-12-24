import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('undoing a deleted branch', () => {
  it('brings back its commits and its link to the remote', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('switch', '--quiet', '-c', 'side');
    await local.commitFile('a.txt', 'a');
    await local.git('push', '--quiet', '-u', 'origin', 'side');
    await local.commitFile('b.txt', 'b');
    await local.git('switch', '--quiet', 'main');
    await roundTrip(local, { type: 'deleteBranch', branch: 'side', force: false });
    await local.performOk({ type: 'undo' });
    expect(await local.git('config', 'branch.side.merge')).toBe('refs/heads/side');
  });

  it('works even after Git cleaned up', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    const oid = await test.commitFile('a.txt', 'a');
    await test.git('switch', '--quiet', 'main');
    await test.performOk({ type: 'deleteBranch', branch: 'side', force: false });
    await test.git('reflog', 'expire', '--expire=now', '--all');
    await test.git('gc', '--quiet', '--prune=now');
    await test.performOk({ type: 'undo' });
    expect(await test.git('rev-parse', 'side')).toBe(oid);
  });
});
