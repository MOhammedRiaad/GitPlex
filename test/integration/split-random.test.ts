import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { committedContent as content, commitAll as save, linesOfCommit as pick, splitLines as split } from '../helpers/splitLines';
import { TestRepo } from '../helpers/testRepo';

it('never loses or adds a line, whatever the files look like', { timeout: 480_000 }, async () => {
  const line = fc.constantFrom('a', 'b', '', '-', '+', '\\ No newline at end of file', 'ü', 'w\r');
  const text = fc
    .tuple(fc.array(line, { maxLength: 9 }), fc.boolean())
    .map(([all, ends]) => all.join('\n') + (ends && all.length > 0 ? '\n' : ''));
  const sorted = (value: string) => (value === '' ? [] : value.replace(/\n$/, '').split('\n')).sort();
  const test = await TestRepo.create();
  await fc.assert(
    fc.asyncProperty(text, text, fc.array(fc.boolean(), { minLength: 1, maxLength: 7 }), async (from, to, coin) => {
      fc.pre(from !== to);
      await test.write('f.txt', from);
      await test.git('add', '--all');
      await test.git('commit', '--quiet', '--allow-empty', '-m', 'From');
      await test.write('f.txt', to);
      const commit = await save(test, 'To');
      const picked = { added: [] as string[], deleted: [] as string[] };
      let at = 0;
      const lines = await pick(test, commit, 'f.txt', ({ kind, text: value }) => {
        const yes = coin[at++ % coin.length]!;
        if (yes) picked[kind as 'added' | 'deleted'].push(value);
        return yes;
      });
      fc.pre(lines.lines.length > 0 && lines.lines.length < at);
      const before = await test.fingerprint();
      const result = await test.perform(split(commit, ['f.txt'], [lines]));
      if (result.status !== 'done') {
        expect(result).toMatchObject({ message: 'One of the two commits would be empty, so nothing changed.' });
        expect(await test.fingerprint()).toBe(before);
        return;
      }
      expect(await content(test, 'HEAD:f.txt')).toBe(to);
      const middle = await content(test, 'HEAD~1:f.txt');
      expect([...sorted(middle), ...picked.deleted].sort()).toEqual([...sorted(from), ...picked.added].sort());
      expect(await test.git('status', '--porcelain')).toBe('');
    }),
    { numRuns: Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 12) },
  );
});
