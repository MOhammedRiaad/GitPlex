import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { linesOf } from '../../src/core/git/spread';
import { roundTrip } from '../helpers/roundTrip';
import { build, contents, history, numRuns } from '../helpers/spread';

const request = { type: 'spreadChanges', pushed: false } as const;

describe('spreading any changes', () => {
  it('changes each line in every commit that has it', { timeout: numRuns * 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(history, fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }), fc.boolean(), async (commits, chosen, remove) => {
        const { test, files } = await build(commits, (count) => `line ${count}`);
        // Every line exists once, and either all of them get another text or all go away, so the result is clear.
        const fixed = new Map<string, string>();
        let next = 0;
        for (const [path, lines] of files) {
          for (const line of lines) if (chosen[next++ % chosen.length]) fixed.set(line, remove ? '' : `fixed ${line}`);
          await test.write(path, lines.map((line) => fixed.get(line) ?? line).join(''));
        }
        if (fixed.size === 0) return;
        await test.git('add', '--all');
        const old = (await test.git('rev-list', 'HEAD')).split('\n');
        await roundTrip(test, request);
        const now = (await test.git('rev-list', 'HEAD')).split('\n');
        expect(now).toHaveLength(old.length);
        for (const [index, oid] of old.slice(0, -1).entries()) {
          for (const path of files.keys()) {
            const expected = linesOf(await contents(test, oid, path)).map((line) => fixed.get(line) ?? line);
            expect(await contents(test, now[index]!, path)).toBe(expected.join(''));
          }
        }
        expect(await test.git('diff', '--cached')).toBe('');
      }),
      { numRuns },
    );
  });
});
