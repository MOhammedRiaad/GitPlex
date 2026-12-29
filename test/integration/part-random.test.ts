import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 6);
const FILES = ['a', 'b c', 'dir/[d]', 'e'];
const LINES = 12;

type Version = Record<string, string | null>;
const content = fc.array(fc.constantFrom('x', 'y', 'one', 'two'), { minLength: LINES, maxLength: LINES });
const base = fc.array(fc.option(content, { freq: 6 }), { minLength: FILES.length, maxLength: FILES.length });
/** Changes, adds or deletes some files. */
const edits = fc.array(
  fc.record({ file: fc.nat(FILES.length - 1), what: fc.constantFrom('line', 'line', 'line', 'delete', 'create'), line: fc.nat(LINES - 1), word: fc.constantFrom('left', 'right', 'both') }),
  { minLength: 1, maxLength: 5 },
);

async function edit(test: TestRepo, changes: { file: number; what: string; line: number; word: string }[]) {
  for (const { file, what, line, word } of changes) {
    const path = FILES[file]!;
    const now = await test.read(path);
    if (what === 'delete') {
      if (now !== null) await test.remove(path);
    } else if (now === null) await test.write(path, `${what === 'create' ? word : 'new'}\n`.repeat(3));
    else {
      const lines = now.split('\n');
      if (line < lines.length - 1) lines[line] = word;
      await test.write(path, lines.join('\n'));
    }
  }
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '--allow-empty', '-m', 'Next');
}

async function version(test: TestRepo): Promise<Version> {
  return Object.fromEntries(await Promise.all(FILES.map(async (file) => [file, await test.read(file)] as const)));
}

it('does to the chosen files what Git does to them for the whole commit, and nothing to others', { timeout: numRuns * 60_000 }, async () => {
  await fc.assert(
    fc.asyncProperty(base, edits, edits, fc.array(fc.boolean(), { minLength: FILES.length, maxLength: FILES.length }), fc.boolean(), fc.boolean(), async (start, theirs, ours, picks, reverse, commits) => {
      const test = await TestRepo.create();
      // Git could take these for renamed files, and then the whole commit follows them where a part can’t.
      await test.git('config', 'merge.renames', 'false');
      for (const [index, lines] of start.entries()) if (lines) await test.write(FILES[index]!, `${index}\n${lines.join('\n')}\n`);
      await test.git('add', '--all');
      await test.git('commit', '--quiet', '--allow-empty', '-m', 'Base');
      if (!reverse) await test.git('switch', '--quiet', '--create', 'side');
      await edit(test, theirs);
      const change = await test.git('rev-parse', 'HEAD');
      if (!reverse) await test.git('switch', '--quiet', 'main');
      await edit(test, ours);
      const head = await test.git('rev-parse', 'HEAD');
      const original = await version(test);
      const inCommit = (await test.git('-c', 'core.quotePath=false', 'show', '--format=', '--name-only', '--no-renames', change)).split('\n');
      const paths = FILES.filter((file, index) => picks[index] && inCommit.includes(file));
      fc.pre(paths.length > 0);

      // The answer: Git’s own copy or revert of the whole commit.
      const whole = await test.git(...(reverse ? ['revert', '--no-commit'] : ['cherry-pick', '--no-commit']), change).then(() => true, () => false);
      const unmerged = (await test.git('-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=U')).split('\n');
      const expected = await version(test);
      await test.git('reset', '--quiet', '--hard', head);
      await test.git('clean', '--quiet', '-d', '--force');

      const before = await test.fingerprint();
      const request = { type: 'pickFiles' as const, commit: change, paths, reverse, as: commits ? ('commit' as const) : ('changes' as const), message: 'Part' };
      const planned = await test.plan(request);
      expect(await test.fingerprint()).toBe(before);
      if (!planned.ok) {
        // Either there’s nothing to do, or the whole commit has trouble with these files as well.
        const nothing = /already/.test(planned.problem);
        expect(nothing ? paths.every((path) => expected[path] === original[path]) : !whole && paths.some((path) => unmerged.includes(path)), planned.problem).toBe(true);
        return;
      }
      const predicted = planned.plan.files?.heading === 'Likely conflicts' ? planned.plan.files.paths : [];
      const result = await test.perform(request);
      const now = await version(test);
      expect(result.status, JSON.stringify(result)).toBe(predicted.length > 0 ? 'conflicts' : 'done');
      if (result.status === 'conflicts') expect(result.files).toEqual(predicted);
      for (const file of FILES) {
        if (!paths.includes(file)) expect(now[file], file).toBe(original[file]);
        else if (predicted.includes(file)) expect(unmerged).toContain(file);
        else expect(now[file], file).toBe(expected[file]);
      }
      if ((await test.service.state()).undo) {
        await test.performOk({ type: 'undo' });
        expect(await test.fingerprint()).toBe(before);
      }
    }),
    { numRuns },
  );
});
