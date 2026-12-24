import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const FILES = ['README.md', 'side.txt', 'dir/deep.txt', 'new file.txt', '[x].txt'];

type Edit = { file: string; change: 'write' | 'delete' | 'stage' | 'unstage'; text: string };
const edit: fc.Arbitrary<Edit> = fc.record({
  file: fc.constantFrom(...FILES),
  change: fc.constantFrom('write', 'write', 'delete', 'stage', 'unstage'),
  text: fc.constantFrom('', 'a', 'a\n', 'b\n', 'one\r\ntwo\r\n', 'ü\0binary'),
});

const operation: fc.Arbitrary<OperationRequest> = fc.constantFrom<OperationRequest>(
  { type: 'commit', message: 'Random', amend: false, all: false },
  { type: 'commit', message: 'Random', amend: false, all: true },
  { type: 'commit', message: '', amend: true, all: false },
  { type: 'uncommit' },
  { type: 'discard', paths: FILES },
  { type: 'switchBranch', branch: 'side' },
  { type: 'merge', source: 'side', strategy: 'auto' },
  { type: 'merge', source: 'side', strategy: 'squash' },
  { type: 'createBranch', name: 'fresh', checkout: true },
  { type: 'deleteBranch', branch: 'side', force: false },
);

async function apply(test: TestRepo, { file, change, text }: Edit) {
  if (change === 'write') await test.write(file, text);
  else if (change === 'delete') await test.remove(file).catch(() => undefined);
  else {
    // Fails when there's nothing to stage or unstage, which is fine.
    const args = change === 'stage' ? ['add', '--all'] : ['reset', '--quiet'];
    await test.git('--literal-pathspecs', ...args, '--', file).catch(() => undefined);
  }
}

describe('undo after any action, from any starting point', () => {
  it('puts everything back exactly', { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(edit, { maxLength: 6 }), operation, async (edits, request) => {
        const test = await TestRepo.create();
        await test.commitFile('dir/deep.txt', 'deep\n');
        await test.git('switch', '--quiet', '-c', 'side');
        await test.commitFile('side.txt', 'side\n');
        await test.git('switch', '--quiet', 'main');
        for (const item of edits) await apply(test, item);

        const before = await test.fingerprint();
        const planned = await test.plan(request);
        fc.pre(planned.ok);
        await test.perform(request);
        if ((await test.service.state()).undo) await test.performOk({ type: 'undo' });
        // When Git refused and there's nothing to undo, nothing may have changed either.
        expect(await test.fingerprint()).toBe(before);
      }),
      { numRuns: Number(process.env['GIT_UI_RANDOM_RUNS'] ?? 12) },
    );
  });
});
