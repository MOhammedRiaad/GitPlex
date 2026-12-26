import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { linesOf } from '../../src/core/git/spread';
import { roundTrip } from '../helpers/roundTrip';
import { build, contents, edit, history, numRuns } from '../helpers/spread';

const request = { type: 'spreadChanges', pushed: false } as const;

describe('spreading messy changes', () => {
  it('never loses or adds a line', { timeout: numRuns * 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(history, fc.array(edit, { minLength: 1, maxLength: 5 }), async (commits, edits) => {
        // Many lines look the same here, and changes are next to each other.
        const { test, files } = await build(commits, (count) => `line ${count % 3}`);
        for (const { file, at, remove, add } of edits) {
          const lines = files.get(file)!;
          lines.splice(Math.min(at, lines.length), remove, ...Array.from({ length: add }, (_, index) => `new ${index % 2}\n`));
        }
        for (const [path, lines] of files) await test.write(path, lines.join(''));
        await test.git('add', '--all');
        const planned = await test.plan(request);
        if (!planned.ok) return;
        const [head, index] = [await test.git('rev-parse', 'HEAD'), await test.git('write-tree')];
        const messages = await test.git('log', '--format=%s');
        await roundTrip(test, request);
        expect(await test.git('write-tree')).toBe(index);
        expect(await test.git('log', '--format=%s')).toBe(messages);
        for (const path of files.keys()) {
          const [before, after, staged] = [linesOf(await contents(test, head, path)), linesOf(await contents(test, 'HEAD', path)), linesOf(await contents(test, '', path))];
          for (const line of new Set([...before, ...after, ...staged])) {
            const amount = (lines: string[]) => lines.filter((other) => other === line).length;
            expect(amount(after)).toBeGreaterThanOrEqual(Math.min(amount(before), amount(staged)));
            expect(amount(after)).toBeLessThanOrEqual(Math.max(amount(before), amount(staged)));
          }
        }
        // What went into the commits isn’t staged anymore.
        const rest = planned.plan.warnings.join(' ');
        if (!rest.includes('stay staged')) expect(await test.git('diff', '--cached')).toBe('');
      }),
      { numRuns },
    );
  });
});
