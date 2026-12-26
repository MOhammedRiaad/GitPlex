import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from './testRepo';

export type PickFiles = Extract<OperationRequest, { type: 'pickFiles' }>;

export const text = (changes: Record<number, string> = {}) => Array.from({ length: 20 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`).join('\n') + '\n';

/** “side” has a commit that changes, adds, deletes and renames files. */
export async function manyThings(): Promise<{ test: TestRepo; change: string }> {
  const test = await TestRepo.create();
  await test.write('a.txt', text());
  await test.write('dir/[b] é.txt', text());
  await test.write('old name.txt', text({ 5: 'five' }));
  await test.write('gone.txt', 'gone\n');
  await test.write('picture.bin', Buffer.from([0, 1, 2, 255]));
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Base');
  await test.git('switch', '--quiet', '--create', 'side');
  await test.write('a.txt', text({ 10: 'ten' }));
  await test.write('dir/[b] é.txt', text({ 10: 'ten' }));
  await test.git('mv', 'old name.txt', 'new name.txt');
  await test.write('new name.txt', text({ 5: 'five', 10: 'ten' }));
  await test.remove('gone.txt');
  await test.write('added.txt', 'added\n');
  await test.write('picture.bin', Buffer.from([0, 9, 9, 254]));
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '--author', 'Ada <ada@example.com>', '--date', '2020-02-03T04:05:06Z', '-m', 'Many things');
  return { test, change: await test.git('rev-parse', 'HEAD') };
}

