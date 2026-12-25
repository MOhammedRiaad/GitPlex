import { expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const planDelete = (test: TestRepo, branch: string) => test.plan({ type: 'deleteBranch', branch, force: false });

it('lists the commits that only the deleted branch has', async () => {
  const test = await TestRepo.create();
  await test.git('switch', '--quiet', '-c', 'team/side');
  await test.commitFile('a.txt', 'a', 'Only here');
  await test.git('switch', '--quiet', 'main');
  expect(await planDelete(test, 'team/side')).toMatchObject({
    plan: { risk: 'danger', commits: { total: 1, items: [{ subject: 'Only here' }] } },
  });

  // Anything else that holds them makes it safe, also a tag or branch with a similar name.
  await test.git('branch', 'side', 'team/side');
  expect(await planDelete(test, 'team/side')).toMatchObject({ plan: { risk: 'safe' } });
  await test.git('branch', '--delete', '--force', 'side');
  await test.git('tag', 'team/side', 'team/side');
  expect(await planDelete(test, 'team/side')).toMatchObject({ plan: { risk: 'safe' } });
});

it('is safe when the commits are on the current branch or the remote', async () => {
  const { local } = await TestRepo.withRemote();
  await local.git('branch', 'merged');
  expect(await planDelete(local, 'merged')).toMatchObject({ plan: { risk: 'safe' } });
  await local.git('switch', '--quiet', '-c', 'pushed');
  await local.commitFile('b.txt', 'b');
  await local.git('push', '--quiet', 'origin', 'pushed');
  await local.git('switch', '--quiet', 'main');
  expect(await planDelete(local, 'pushed')).toMatchObject({ plan: { risk: 'safe' } });
});
