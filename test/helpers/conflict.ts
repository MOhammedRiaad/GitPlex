import { TestRepo } from './testRepo';

/** A name that Git would read as a pattern. */
export const CONFLICTED = 'a [b].txt';

/** Both sides change the file, and a merge stops. */
export async function conflicted(base: string, ours: string, theirs: string, test?: TestRepo) {
  test ??= await TestRepo.create();
  await test.commitFile(CONFLICTED, base, 'Base');
  await test.git('switch', '--quiet', '-c', 'other');
  await test.commitFile(CONFLICTED, theirs, 'Theirs');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile(CONFLICTED, ours, 'Ours');
  await test.perform({ type: 'merge', source: 'other', strategy: 'auto' });
  return test;
}
