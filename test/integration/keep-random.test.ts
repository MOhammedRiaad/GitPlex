import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 4);
const MINE = 'mine, and nobody else knows\n';

/** Commits on two branches that change the kept file, others, or both. */
const history = fc.array(fc.record({ side: fc.boolean(), files: fc.subarray(['conf', 'a', 'b'], { minLength: 1 }) }), { minLength: 1, maxLength: 5 });
const choices = fc.array(fc.nat(13), { minLength: 1, maxLength: 5 });

async function pick(test: TestRepo, choice: number): Promise<OperationRequest> {
  const state = await test.service.state();
  const other = state.head.branch === 'main' ? 'side' : 'main';
  const [newest, before = newest!] = (await test.git('rev-list', '--max-count=2', 'HEAD')).split('\n') as [string, string?];
  const theirs = await test.git('rev-parse', other);
  if (state.inProgress) {
    if (state.conflicted.length > 0) return choice % 2 === 0 ? { type: 'abort' } : { type: 'resolve', paths: state.conflicted.map(({ path }) => path), side: 'theirs' };
    return choice % 3 === 0 ? { type: 'abort' } : { type: 'continue' };
  }
  const options: OperationRequest[] = [
    { type: 'switchBranch', branch: other },
    { type: 'merge', source: other, strategy: 'auto' },
    { type: 'merge', source: other, strategy: 'rebase' },
    { type: 'merge', source: other, strategy: 'squash' },
    { type: 'cherryPick', commit: theirs },
    { type: 'revert', commit: newest },
    { type: 'goBack', commit: before, message: 'Back' },
    { type: 'moveBranch', commit: theirs, keep: 'nothing' },
    { type: 'moveBranch', commit: before, keep: 'staged' },
    { type: 'takeVersion', commit: theirs, paths: ['conf'] },
    { type: 'commit', message: 'All', amend: false, all: true },
    { type: 'stash', message: '', untracked: true },
    { type: 'undo' },
    { type: 'redo' },
  ];
  return options[choice]!;
}

it('nothing ever changes a file that somebody keeps to themselves', { timeout: numRuns * 60_000 }, async () => {
  await fc.assert(
    fc.asyncProperty(history, choices, async (commits, operations) => {
      const test = await TestRepo.create();
      for (const name of ['conf', 'a', 'b']) await test.commitFile(name, `${name}\n`);
      await test.git('branch', 'side');
      for (const [index, { side, files }] of commits.entries()) {
        await test.git('switch', '--quiet', side ? 'side' : 'main');
        for (const name of files) await test.write(name, `${name} ${index}\n`);
        await test.git('commit', '--quiet', '--all', '-m', `Commit ${index}`);
      }
      await test.git('switch', '--quiet', 'main');
      await test.write('conf', MINE);
      await test.performOk({ type: 'keepToYourself', path: 'conf', keep: true });
      for (const choice of operations) {
        const request = await pick(test, choice);
        const planned = await test.plan(request);
        if (planned.ok) await test.service.execute(request, planned.plan.fingerprint);
        expect(await test.read('conf'), JSON.stringify(request)).toBe(MINE);
        expect((await test.service.state()).kept, JSON.stringify(request)).toEqual(['conf']);
      }
      // Whatever is committed by now, it isn’t the kept version.
      expect(await test.git('log', '--all', '--format=%s', `-S${MINE.trim()}`, '--', 'conf')).toBe('');
      await test.performOk({ type: 'keepToYourself', path: 'conf', keep: false }).catch((error: Error) => {
        if (!error.message.includes('in progress')) throw error;
      });
    }),
    { numRuns },
  );
});
