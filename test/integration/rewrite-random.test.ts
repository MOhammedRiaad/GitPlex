import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { readRewrite } from '../../src/core/git/rewrite';
import { TestRepo } from '../helpers/testRepo';

const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 5);
const FILES = ['a', 'b c'];
const step = fc.record({
  file: fc.constantFrom(...FILES),
  line: fc.nat(14),
  word: fc.constantFrom('x', '+y', '-z', '@@ q', ' ## r ##', '1:  abcdef0 = 1:  abcdef1 s'),
  title: fc.constantFrom('One', 'Two', 'Three', '- : 1: = Four'),
});
const work = fc.array(step, { maxLength: 4 });

/** What a commit does, read without the command that this is about. */
async function meaning(test: TestRepo, oid: string): Promise<string> {
  const message = await test.git('show', '--no-patch', '--format=%an <%ae>%n%B', oid);
  const patch = await test.git('show', '--format=', '--no-color', oid);
  return JSON.stringify([message.trim(), patch.split('\n').filter((line) => /^[-+]/.test(line) || line.startsWith('diff'))]);
}

it('lists every commit once, and says it changed exactly when it does something else', { timeout: numRuns * 60_000 }, async () => {
  await fc.assert(
    fc.asyncProperty(work, work, work, async (shared, left, right) => {
      const test = await TestRepo.create();
      for (const file of FILES) await test.write(file, Array.from({ length: 15 }, (_, index) => `${index}\n`).join(''));
      await test.git('add', '--all');
      await test.git('commit', '--quiet', '-m', 'Base');
      await test.git('branch', 'base');
      for (const [name, steps] of [['old', [...shared, ...left]], ['new', [...right, ...shared]]] as const) {
        await test.git('switch', '--quiet', '--create', name, 'base');
        for (const { file, line, word, title } of steps) {
          const lines = (await test.read(file))!.split('\n');
          lines[line] = word;
          await test.write(file, lines.join('\n'));
          await test.git('commit', '--quiet', '--all', '--allow-empty', '-m', title);
        }
      }
      const { pairs } = await readRewrite(test.repo, { left: 'old', right: 'new' });
      const list = async (range: string) => (await test.git('rev-list', range)).split('\n').filter(Boolean).sort();
      expect(pairs.flatMap(({ before }) => before?.oid ?? []).sort()).toEqual(await list('new..old'));
      expect(pairs.flatMap(({ after }) => after?.oid ?? []).sort()).toEqual(await list('old..new'));
      for (const { kind, before, after, parts } of pairs) {
        expect(kind === 'gone' ? !after : kind === 'added' ? !before : before && after).toBeTruthy();
        expect(parts.length > 0).toBe(kind === 'changed');
        if (before && after) expect(kind === 'changed', JSON.stringify({ before, after, parts })).toBe((await meaning(test, before.oid)) !== (await meaning(test, after.oid)));
      }
    }),
    { numRuns },
  );
});
