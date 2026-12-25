import { join } from 'node:path';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { CONFLICTED as FILE, conflicted } from './conflict';
import { TestRepo } from './testRepo';

/** Conflicts in random files. In two test files, because those run side by side. */
export function settlesAsGitWould() {
  it('settles conflicts exactly as Git would', { timeout: 480_000 }, async () => {
    const line = fc.constantFrom('a', 'b', 'c', '', 'ü', '<<<<<<<x', '========');
    const text = fc
      .tuple(fc.array(line, { maxLength: 8 }), fc.boolean())
      .map(([all, ends]) => all.join('\n') + (ends && all.length > 0 ? '\n' : ''));
    const test = await TestRepo.create();
    const start = await test.git('rev-parse', 'HEAD');
    let checked = 0;
    await fc.assert(
      fc.asyncProperty(text, text, text, async (base, ours, theirs) => {
        fc.pre(new Set([base, ours, theirs]).size === 3);
        await test.git('merge', '--abort').catch(() => undefined);
        await test.git('switch', '--quiet', '--force', '--detach', start);
        await test.git('branch', '--force', 'main', start);
        await test.git('switch', '--quiet', 'main');
        await test.git('branch', '-D', 'other').catch(() => undefined);
        await conflicted(base, ours, theirs, test);
        const file = await test.service.conflict(FILE);
        if (file.status !== 'places') return;
        checked++;
        const parts = { ours, base, theirs };
        for (const [name, content] of Object.entries(parts)) await test.write(join('..', name), content);
        const marked = (await test.read(FILE))!;
        for (const side of ['ours', 'theirs'] as const) {
          const expected = await test.runner.run(test.root, ['merge-file', '-p', `--${side}`, '../ours', '../base', '../theirs']);
          await test.write(FILE, marked);
          await test.git('update-index', '--unresolve', FILE);
          await test.performOk({ type: 'resolvePlaces', path: FILE, conflict: file.id, choices: file.places.map(() => side) });
          expect(await test.read(FILE)).toBe(expected.stdout);
        }
      }),
      { numRuns: Number(process.env['GIT_UI_RANDOM_RUNS'] ?? 8) },
    );
    expect(checked).toBeGreaterThan(0);
  });
}
