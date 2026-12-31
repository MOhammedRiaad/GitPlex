import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { damageObject, isIntact, overwrite, packFile } from '../helpers/damage';
import { TestRepo } from '../helpers/testRepo';

const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 4);

async function pushed(): Promise<{ local: TestRepo; remote: TestRepo }> {
  const { local, remote } = await TestRepo.withRemote();
  await local.git('config', 'gc.auto', '0');
  for (const [index, file] of ['a.txt', 'dir/b.txt', 'a.txt', 'dir/c.txt', 'dir/b.txt'].entries()) await local.commitFile(file, `${file} ${index}\n`, `Commit ${index}`);
  await local.git('tag', '-a', 'v1', '-m', 'Version 1', 'HEAD~2');
  await local.git('push', '--quiet', '--tags', 'origin', 'main');
  return { local, remote };
}

it('gets missing parts from the remote, also with settings that change how Git fetches', async () => {
  const { local } = await pushed();
  await local.git('config', 'remote.origin.fetch', '+refs/heads/none:refs/remotes/origin/none');
  await local.git('config', 'transfer.fsckObjects', 'true');
  const refs = await local.git('for-each-ref');
  await damageObject(local, 'HEAD~3:dir', 'empty');
  await damageObject(local, 'HEAD~2', 'gone');
  const result = await local.service.repair({ download: true });
  expect(result).toMatchObject({ problems: [], trouble: null });
  expect(result.fixed).toContain('Downloaded the history from origin.');
  expect(isIntact(local)).toBe(true);
  expect(await local.git('for-each-ref')).toBe(refs);
  expect((await local.git('count-objects', '-v')).match(/garbage: (\d+)/)![1]).toBe('0');
});

it('gets a damaged pack back, even when the remote sends one with the same name', async () => {
  const { local, remote } = await pushed();
  const clone = await TestRepo.clone(remote);
  await clone.git('gc', '--quiet');
  await overwrite(await packFile(clone, 'pack'), 300);
  expect((await clone.service.check()).problems.length).toBeGreaterThan(0);
  expect(await clone.service.repair({ download: true })).toMatchObject({ problems: [], trouble: null });
  expect(isIntact(clone)).toBe(true);
  expect(await clone.git('rev-parse', 'HEAD')).toBe(await local.git('rev-parse', 'HEAD'));
});

it.each(['HEAD^{tree}', 'HEAD'])('makes the list of staged files again once %s is back', async (revision) => {
  const { local } = await pushed();
  await local.write('a.txt', 'my own edit\n');
  await damageObject(local, revision, 'gone');
  // Git stops at this one, so the other damage only shows up later.
  await writeFile(join(local.root, '.git/index'), '');
  const result = await local.service.repair({ download: true });
  expect(result).toMatchObject({ problems: [], trouble: null });
  expect(result.fixed.filter((text) => text.includes('staged files'))).toEqual(['Made a new list of staged files. Your files stayed as they are, and nothing is staged now.']);
  expect(await local.git('status', '--short')).toBe(' M a.txt');
});

it('makes that list also when an earlier repair didn’t download anything', async () => {
  const { local } = await pushed();
  await local.write('a.txt', 'my own edit\n');
  await damageObject(local, 'HEAD^{tree}', 'gone');
  await writeFile(join(local.root, '.git/index'), '');
  const first = await local.service.repair({ download: false });
  expect(first.problems).not.toEqual([]);
  expect(first.fixed).toEqual(['Moved the list of staged files out of the way. Your files stayed as they are.']);
  const second = await local.service.repair({ download: true });
  expect(second).toMatchObject({ problems: [], trouble: null });
  expect(second.fixed.at(-1)).toMatch(/^Made a new list of staged files/);
  expect(await local.git('status', '--short')).toBe(' M a.txt');
});

it('says when the remote can’t be reached, and still repairs what it can', async () => {
  const { local } = await pushed();
  await local.git('remote', 'set-url', 'origin', join(local.root, 'nowhere'));
  await damageObject(local, 'HEAD:a.txt', 'gone');
  await damageObject(local, 'HEAD~4:a.txt', 'gone');
  const result = await local.service.repair({ download: true });
  expect(result.trouble).toMatch(/^GitPlex couldn’t download the history from origin\. /);
  expect(result.fixed).toEqual(['Took a missing part from your own files.']);
  // Commit 1 didn’t touch the file.
  expect(result.problems).toEqual([expect.stringMatching(/^a\.txt, as it was in “Commit [01]”$/)]);
});

it('brings back everything that was pushed, whatever breaks, and never touches a file', { timeout: numRuns * 60_000 }, async () => {
  const hit = fc.record({ object: fc.nat(30), how: fc.constantFrom('empty' as const, 'garbage' as const, 'gone' as const) });
  await fc.assert(
    fc.asyncProperty(fc.uniqueArray(hit, { minLength: 1, maxLength: 5, selector: ({ object }) => object }), fc.boolean(), fc.boolean(), async (hits, breakBranch, breakIndex) => {
      const { local } = await pushed();
      await local.write('a.txt', 'my own edit\n');
      await local.write('new.txt', 'my own file\n');
      const refs = await local.git('for-each-ref');
      const objects = [...new Set((await local.git('rev-list', '--objects', '--all')).split('\n').map((line) => line.split(' ')[0]!))];
      for (const oid of new Set(hits.map(({ object }) => objects[object % objects.length]!))) await damageObject(local, oid, hits[0]!.how);
      if (breakBranch) await writeFile(join(local.root, '.git/refs/heads/main'), '');
      if (breakIndex) await writeFile(join(local.root, '.git/index'), '');

      const result = await local.service.repair({ download: true });
      expect(result, JSON.stringify(result)).toMatchObject({ problems: [], trouble: null });
      expect(isIntact(local)).toBe(true);
      expect(await local.git('for-each-ref')).toBe(refs);
      expect(await local.read('a.txt')).toBe('my own edit\n');
      expect(await local.git('status', '--short')).toBe(' M a.txt\n?? new.txt');
      expect((await local.service.check()).problems).toEqual([]);
    }),
    { numRuns },
  );
});
