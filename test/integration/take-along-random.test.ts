import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { readEditableCommits } from '../../src/core/git/editableCommits';
import type { OperationRequest, OperationResult } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 4);
const FILES = ['a', 'b', 'dir/c'];
const base = (name: string) => ['top', 'x', 'x', `middle of ${name}`, 'x', 'x', 'end', ''].join('\n');

/** Changes to the first or last line, so that some fit together and some don't. */
const change = fc.record({ file: fc.constantFrom(...FILES), place: fc.constantFrom('top', 'end') });
const commits = fc.array(fc.record({ change, side: fc.constantFrom('main', 'other') }), { minLength: 1, maxLength: 3 });
const edits = fc.array(fc.record({ change, stage: fc.boolean() }), { minLength: 1, maxLength: 3 });
const request = fc.constantFrom<OperationRequest | 'reorder'>(
  { type: 'switchBranch', branch: 'other' },
  { type: 'createBranch', name: 'fresh', startPoint: 'other', checkout: true },
  { type: 'merge', source: 'other', strategy: 'auto' },
  { type: 'merge', source: 'other', strategy: 'no-ff' },
  { type: 'merge', source: 'other', strategy: 'rebase' },
  'reorder',
);
const ending = fc.constantFrom('finish', 'finish', 'abort', 'skip');

async function edit(test: TestRepo, { file, place }: { file: string; place: string }, mark: string) {
  const text = (await test.read(file))!.split('\n');
  text[place === 'top' ? 0 : 6] = mark;
  await test.write(file, text.join('\n'));
}

/** Every place where a change could still be. */
async function everything(test: TestRepo): Promise<string> {
  const files = await Promise.all(FILES.map((file) => test.read(file)));
  const stashes = await test.git('stash', 'list', '--patch');
  return [...files, stashes, await test.git('diff', '--cached')].join('\n');
}

/** Swaps the latest commits around, which can conflict like any rebase. */
async function reorder(test: TestRepo): Promise<OperationRequest> {
  const { commits } = await readEditableCommits(test.repo);
  // Not the first one, which has the files that the others change.
  const latest = commits.slice(0, -1);
  fc.pre(latest.length > 1);
  return {
    type: 'rebase',
    base: latest.at(-1)!.parents[0]!,
    items: latest.map((commit) => ({ commit: commit.oid, action: 'pick' })),
  };
}

it('never loses a change, and undo always goes back to the start', { timeout: numRuns * 60_000 }, async () => {
  await fc.assert(
    fc.asyncProperty(commits, edits, request, ending, async (history, own, chosen, end) => {
      const test = await TestRepo.create();
      for (const file of FILES) await test.write(file, base(file));
      await test.git('add', '--all');
      await test.git('commit', '--quiet', '-m', 'Base');
      await test.git('branch', 'other');
      for (const [index, commit] of history.entries()) {
        await test.git('switch', '--quiet', commit.side);
        await edit(test, commit.change, `${commit.side} ${index}`);
        await test.git('commit', '--quiet', '--all', '-m', `Commit ${index}`);
      }
      await test.git('switch', '--quiet', 'main');
      for (const [index, item] of own.entries()) {
        await edit(test, item.change, `mine ${index}`);
        if (item.stage) await test.git('add', '--', item.change.file);
      }
      // Later edits replace earlier ones, so only look for what's there now.
      const files = (await Promise.all(FILES.map((file) => test.read(file)))).join('\n');
      const marks = own.map((_, index) => `mine ${index}`).filter((mark) => files.includes(mark));
      const action = chosen === 'reorder' ? await reorder(test) : chosen;
      const before = await test.fingerprint();

      const planned = await test.plan(action);
      fc.pre(planned.ok);
      let result: OperationResult = await test.perform(action);
      expect(result.status).not.toBe('changed');
      const check = async () => {
        const found = await everything(test);
        for (const mark of marks) expect(found, JSON.stringify(result)).toContain(mark);
      };
      await check();
      for (let turn = 0; (await test.service.state()).inProgress; turn++) {
        expect(turn).toBeLessThan(10);
        const { conflicted } = await test.service.state();
        if (end !== 'finish') result = await test.perform({ type: end === 'skip' && (action.type === 'rebase' || (action.type === 'merge' && action.strategy === 'rebase')) ? 'skip' : 'abort' });
        else {
          if (conflicted.length > 0) await test.performOk({ type: 'resolve', paths: conflicted.map(({ path }) => path), side: 'theirs' });
          result = await test.perform({ type: 'continue' });
          // With these choices, a commit can have nothing left in it.
          if (result.status === 'failed') result = await test.perform({ type: 'skip' });
        }
        await check();
      }
      const { undo } = await test.service.state();
      if (undo) await test.performOk({ type: 'undo' });
      expect(await test.fingerprint()).toBe(before);
    }),
    { numRuns },
  );
});
