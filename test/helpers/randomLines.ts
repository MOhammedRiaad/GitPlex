import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { linesRequest, stagedContent } from './lines';
import { TestRepo } from './testRepo';

const line = fc.constantFrom('a', 'b', 'c', '', '-', '+', ' x', '\\ No newline at end of file', 'ü', 'w\r');
const content = fc
  .tuple(fc.array(line, { maxLength: 14 }), fc.boolean())
  .map(([lines, ends]) => lines.join('\n') + (ends && lines.length > 0 ? '\n' : ''));
const linesOf = (text: string) => (text === '' ? [] : text.replace(/\n$/, '').split('\n')).sort();
const utf8 = (bytes: string | null) => Buffer.from(bytes ?? '', 'latin1').toString('utf8');

/** Lines of random files. In two test files, because those run side by side. */
export function takesExactlyTheChosenLines() {
  it('Git takes exactly the chosen lines, whatever the file looks like', { timeout: 480_000 }, async () => {
    const test = await TestRepo.create();
    await fc.assert(
      fc.asyncProperty(content, content, fc.array(fc.boolean(), { minLength: 1, maxLength: 7 }), async (before, after, coin) => {
        fc.pre(before !== after);
        await test.write('f.txt', before);
        await test.git('add', 'f.txt');
        await test.write('f.txt', after);
        const picked = { added: [] as string[], deleted: [] as string[] };
        const pick = (item: { kind: string; text: string }, index: number) => {
          const yes = coin[index % coin.length]!;
          if (yes) picked[item.kind as 'added' | 'deleted'].push(item.text);
          return yes;
        };

        const staging = await linesRequest(test, 'stageLines', 'f.txt', pick);
        fc.pre(staging.lines.length > 0);
        await test.performOk(staging);
        const staged = utf8(await stagedContent(test, 'f.txt'));
        expect([...linesOf(staged), ...picked.deleted].sort()).toEqual([...linesOf(before), ...picked.added].sort());
        expect(await test.read('f.txt')).toBe(after);

        // Discarding everything that's left makes the file match what's staged.
        if (staged !== after) {
          await test.performOk(await linesRequest(test, 'discardLines', 'f.txt', () => true));
          expect(await test.read('f.txt')).toBe(staged);
        }
      }),
      { numRuns: Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 12) },
    );
  });
}
