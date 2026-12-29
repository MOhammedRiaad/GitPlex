import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

type Change = { files: [string, string | null][]; side: 'main' | 'branch' | 'merge' };
const FILES = ['secret', 'secret/in', 'a "b"', 'dir/secret', 'dir/x', 'ü'].filter((name) => process.platform !== 'win32' || !name.includes('"'));
const change: fc.Arbitrary<Change> = fc.record({
  files: fc.array(fc.tuple(fc.constantFrom(...FILES), fc.constantFrom(null, '1\n', '2\n')), { maxLength: 3 }),
  side: fc.constantFrom('main', 'main', 'branch', 'merge'),
});

async function apply(test: TestRepo, files: Change['files']) {
  for (const [file, text] of files) {
    if (file === 'secret/in' && (await test.read('secret')) !== null) await test.remove('secret');
    if (file === 'secret') await test.remove('secret').catch(() => undefined);
    if (text !== null) await test.write(file, text);
    else await test.remove(file).catch(() => undefined);
  }
  await test.git('add', '--all');
}

interface Commit {
  subject: string;
  tree: string;
  parents: string[];
}

/** Every commit by its subject, which is different for each, with its files but without `path`. */
async function read(test: TestRepo, path: string): Promise<Map<string, Commit>> {
  const log = await test.git('log', '--branches', '--topo-order', '--format=%H %P|%s');
  const commits = new Map<string, Commit>();
  const names = new Map<string, string>();
  for (const line of log.split('\n').reverse()) {
    const [ids, subject] = line.split('|') as [string, string];
    const [oid, ...parents] = ids.trim().split(' ') as [string, ...string[]];
    names.set(oid, subject);
    const files = (await test.git('ls-tree', '-r', '-z', oid)).split('\0').filter((entry) => {
      const name = entry.slice(entry.indexOf('\t') + 1);
      return entry !== '' && name !== path && !name.startsWith(`${path}/`);
    });
    commits.set(subject, { subject, tree: files.join('\n'), parents: parents.map((parent) => names.get(parent)!) });
  }
  return commits;
}

const runs = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 5);

describe('removing any file from any history', () => {
  it('keeps every other file in every commit, and all merges', { timeout: runs * 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(change, { minLength: 1, maxLength: 7 }), fc.constantFrom('secret', 'dir', 'dir/secret', 'ü'), async (changes, path) => {
        const test = await TestRepo.create();
        for (const [index, { files, side }] of changes.entries()) {
          if (side !== 'main') await test.git('switch', '--quiet', '-C', 'side', index % 2 === 0 ? 'HEAD' : 'main~0');
          await apply(test, files);
          await test.git('commit', '--quiet', '--allow-empty', '-m', `Change ${index}`);
          if (side === 'main') continue;
          await test.git('switch', '--quiet', 'main');
          if (side === 'merge') await test.git('merge', '--quiet', '--no-ff', '-m', `Merge ${index}`, 'side');
        }
        const before = await read(test, path);
        const start = await test.fingerprint();
        const planned = await test.plan({ type: 'removeFromHistory', path, ignore: false });
        const has = (await test.git('--literal-pathspecs', 'log', '--branches', '--full-history', '--format=%H', '--', path)) !== '';
        expect(planned.ok).toBe(has);
        if (!has) return;
        await test.performOk({ type: 'removeFromHistory', path, ignore: false });
        const after = await read(test, path);
        expect(await test.git('--literal-pathspecs', 'log', '--branches', '--full-history', '-m', '--format=%H', '--', path)).toBe('');

        // The nearest commit that’s still there, for the ones that had nothing else in them.
        const place = (subject: string): string => (after.has(subject) ? subject : place(before.get(subject)!.parents[0]!));
        for (const { subject, tree, parents } of before.values()) {
          const now = after.get(subject);
          if (!now) {
            expect(tree).toBe(before.get(parents[0]!)!.tree);
            expect(parents).toHaveLength(1);
            continue;
          }
          expect(now.tree).toBe(tree);
          expect(now.parents).toEqual([...new Set(parents.map(place))]);
        }
        await test.git('fsck', '--strict');
        await test.performOk({ type: 'undo' });
        expect(await test.fingerprint()).toBe(start);
      }),
      { numRuns: runs },
    );
  });
});
