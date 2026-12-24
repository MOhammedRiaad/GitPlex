import { expect } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import type { TestRepo } from './testRepo';

/** Runs an action, undoes it and redoes it, checking that each step lands exactly where it should. */
export async function roundTrip(test: TestRepo, request: OperationRequest) {
  const before = await test.fingerprint();
  await test.performOk(request);
  const after = await test.fingerprint();
  expect(after).not.toBe(before);
  await test.performOk({ type: 'undo' });
  expect(await test.fingerprint()).toBe(before);
  await test.performOk({ type: 'redo' });
  expect(await test.fingerprint()).toBe(after);
}

/** Staged, unstaged, half-staged and untracked changes. */
export async function dirty(test: TestRepo) {
  await test.commitFile('tracked.txt', 'one\n');
  await test.write('tracked.txt', 'two\n');
  await test.write('staged.txt', 'staged\n');
  await test.git('add', 'staged.txt');
  await test.write('staged.txt', 'staged, then edited\n');
  await test.write('folder/untracked.txt', 'untracked\n');
}
