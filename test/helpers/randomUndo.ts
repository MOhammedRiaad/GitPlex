import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from './testRepo';

export const FILES = ['README.md', 'side.txt', 'dir/deep.txt', 'new file.txt', '[x].txt'];

type Edit = { file: string; change: 'write' | 'delete' | 'stage' | 'unstage'; text: string };
const edit: fc.Arbitrary<Edit> = fc.record({
  file: fc.constantFrom(...FILES),
  change: fc.constantFrom('write', 'write', 'delete', 'stage', 'unstage'),
  text: fc.constantFrom('', 'a', 'a\n', 'b\n', 'one\r\ntwo\r\n', 'ü\0binary'),
});

async function apply(test: TestRepo, { file, change, text }: Edit) {
  if (change === 'write') await test.write(file, text);
  else if (change === 'delete') await test.remove(file).catch(() => undefined);
  else {
    // Fails when there's nothing to stage or unstage, which is fine.
    const args = change === 'stage' ? ['add', '--all'] : ['reset', '--quiet'];
    await test.git('--literal-pathspecs', ...args, '--', file).catch(() => undefined);
  }
}

/**
 * Undo after one of `requests` puts everything back exactly, from any starting point. Each kind of
 * action has its own test file, because files run side by side and every case starts many processes.
 */
export function undoesExactly(...requests: (OperationRequest | ((test: TestRepo) => Promise<OperationRequest>))[]) {
  const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 5);
  // A case takes up to 10 seconds on a slow computer. This is only here to notice one that hangs.
  it('puts everything back exactly', { timeout: numRuns * 40_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(edit, { maxLength: 6 }), fc.constantFrom(...requests), async (edits, choice) => {
        const test = await TestRepo.create();
        await test.commitFile('dir/deep.txt', 'deep\n');
        await test.git('switch', '--quiet', '-c', 'side');
        await test.commitFile('side.txt', 'side\n');
        await test.git('switch', '--quiet', 'main');
        for (const item of edits) await apply(test, item);

        const before = await test.fingerprint();
        const request = typeof choice === 'function' ? await choice(test) : choice;
        const planned = await test.plan(request);
        fc.pre(planned.ok);
        await test.perform(request);
        if ((await test.service.state()).undo) await test.performOk({ type: 'undo' });
        // When Git refused and there's nothing to undo, nothing may have changed either.
        expect(await test.fingerprint()).toBe(before);
      }),
      { numRuns },
    );
  });
}
