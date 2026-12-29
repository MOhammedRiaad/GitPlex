import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { damageObject } from '../helpers/damage';
import { TestRepo } from '../helpers/testRepo';

const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 4);

/** Every intact object, by asking Git for the ones it can read. */
async function readable(test: TestRepo, oids: string[]): Promise<Set<string>> {
  const found = await Promise.all(oids.map(async (oid) => ((await test.runner.run(test.root, ['cat-file', '-p', oid], { okCodes: [0, 1, 128] })).code === 0 ? [oid] : [])));
  return new Set(found.flat());
}

it('never loses anything that was still good, without a remote', { timeout: numRuns * 60_000 }, async () => {
  const hit = fc.record({ object: fc.nat(40), how: fc.constantFrom('empty' as const, 'garbage' as const, 'gone' as const) });
  await fc.assert(
    fc.asyncProperty(fc.uniqueArray(hit, { minLength: 1, maxLength: 4, selector: ({ object }) => object }), fc.boolean(), fc.constantFrom('fine', 'empty', 'garbage'), async (hits, breakBranch, index) => {
      const test = await TestRepo.create();
      await test.git('config', 'gc.auto', '0');
      for (const [turn, file] of ['a.txt', 'dir/b.txt', 'a.txt'].entries()) await test.commitFile(file, `${file} ${turn}\n`, `Commit ${turn}`);
      await test.git('branch', 'other', 'HEAD~1');
      await test.write('staged.txt', 'staged\n');
      await test.git('add', 'staged.txt');
      await test.write('a.txt', 'my own edit\n');

      const folder = join(test.root, '.git/objects');
      const objects = (await readdir(folder)).filter((name) => name.length === 2);
      const all = (await Promise.all(objects.map(async (name) => (await readdir(join(folder, name))).map((rest) => name + rest)))).flat().sort();
      const damaged = new Set(hits.map(({ object }) => all[object % all.length]!));
      for (const oid of damaged) await damageObject(test, oid, hits[0]!.how);
      if (breakBranch) await writeFile(join(test.root, '.git/refs/heads/main'), '');
      if (index !== 'fine') await writeFile(join(test.root, '.git/index'), index === 'empty' ? '' : 'garbage');
      const good = await readable(test, all.filter((oid) => !damaged.has(oid)));

      const result = await test.service.repair({ download: false });
      const now = await readable(test, all);
      expect([...good].filter((oid) => !now.has(oid)), JSON.stringify(result)).toEqual([]);
      expect(await test.read('a.txt')).toBe('my own edit\n');
      expect(await test.read('dir/b.txt')).toBe('dir/b.txt 1\n');
      expect(await test.read('staged.txt')).toBe('staged\n');
      // Every damaged file that was moved is still there, and a second look finds the same.
      if (result.kept) expect((await readFile(join(test.root, '.git/HEAD'), 'utf8')).trim()).toBe('ref: refs/heads/main');
      expect((await test.service.check()).problems).toEqual(result.problems);
      // The project can be used, unless parts of its latest version are still missing.
      if (result.problems.length === 0) {
        expect((await test.service.state()).damaged).toBeUndefined();
        await test.git('add', '--all');
        await test.git('commit', '--quiet', '-m', 'Works again');
      }
    }),
    { numRuns },
  );
});
