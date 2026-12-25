import { TestRepo } from './testRepo';

export const remove = (path: string, ignore = false) => ({ type: 'removeFromHistory' as const, path, ignore });
export const SECRET = 'config/a [b] ü.env';
/** Every name that any commit on a branch or tag has. */
export const everyName = async (test: TestRepo) =>
  new Set((await test.runner.run(test.root, ['log', '--branches', '--tags', 'HEAD', '-m', '--root', '--format=', '--name-only', '-z'])).stdout.split(/[\0\n]/).filter(Boolean));
export const subjects = (test: TestRepo, ...revisions: string[]) => test.git('log', '--topo-order', '--format=%s', ...revisions);

/** A password that came in with other changes, was changed on its own, and went on to another branch. */
export async function leaked(): Promise<TestRepo> {
  const test = await TestRepo.create();
  await test.write(SECRET, 'one\n');
  await test.write('app.txt', 'app\n');
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Add the app');
  await test.commitFile(SECRET, 'two\n', 'Only the password');
  await test.git('tag', 'v1');
  await test.git('tag', '-a', 'v2', '-m', 'Second\n\nversion');
  await test.git('switch', '--quiet', '-c', 'side');
  await test.commitFile('side.txt', 'side\n', 'Side');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile('app.txt', 'app 2\n', 'Change the app');
  await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge side', 'side');
  return test;
}
