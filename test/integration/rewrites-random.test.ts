import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

type Change = { file: string; text: string | null; side: boolean };
const change: fc.Arbitrary<Change> = fc.record({
  // One is a folder of the same name as another.
  file: fc.constantFrom('a', 'b/c', 'b', '[a]', 'ü x'),
  text: fc.constantFrom(null, '1\n', '2\n', ''),
  side: fc.boolean(),
});

async function make(test: TestRepo, { file, text }: Change) {
  const other = file === 'b' ? 'b/c' : file === 'b/c' ? 'b' : null;
  if (other && text !== null && (await test.read(other)) !== null) await test.remove('b');
  if (text !== null) await test.write(file, text);
  else await test.remove(file).catch(() => undefined);
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '--allow-empty', '-m', `Change ${file}`);
}

const runs = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 5);

describe('with any history, merges included', () => {
  it('going back gives the same files, and combining keeps them', { timeout: runs * 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(change, { minLength: 2, maxLength: 6 }), fc.nat(), async (changes, which) => {
        const test = await TestRepo.create();
        for (const item of changes) {
          if (item.side) await test.git('switch', '--quiet', '-c', 'side');
          await make(test, item);
          if (!item.side) continue;
          await test.git('switch', '--quiet', 'main');
          await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
          await test.git('branch', '--quiet', '-D', 'side');
        }
        await test.write('README.md', 'edited\n');
        await test.write('new', 'new\n');
        const before = await test.fingerprint();
        const older = (await test.git('rev-list', 'HEAD')).split('\n').slice(1);
        const commit = older[which % older.length]!;
        const tree = (revision: string) => test.git('rev-parse', `${revision}^{tree}`);
        const [now, then] = [await tree('HEAD'), await tree(commit)];

        const back = await test.plan({ type: 'goBack', commit, message: 'Back' });
        expect(back.ok).toBe(now !== then);
        if (back.ok) {
          await test.performOk({ type: 'goBack', commit, message: 'Back' });
          expect(await tree('HEAD')).toBe(then);
          expect(await test.git('status', '--porcelain')).toContain('M README.md\n?? new');
          await test.performOk({ type: 'undo' });
          expect(await test.fingerprint()).toBe(before);
        }

        const combined = await test.plan({ type: 'combineCommits', commit, message: 'One' });
        if (combined.ok) {
          const parents = await test.git('log', '-1', '--format=%P', commit);
          await test.performOk({ type: 'combineCommits', commit, message: 'One' });
          expect(await tree('HEAD')).toBe(now);
          expect(await test.git('log', '-1', '--format=%P')).toBe(parents);
          await test.performOk({ type: 'undo' });
          expect(await test.fingerprint()).toBe(before);
        } else {
          expect(combined.problem).toMatch(/came in with a merge|cancel each other out/);
        }
      }),
      { numRuns: runs },
    );
  });
});
