import { describe, expect, it } from 'vitest';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const stash = { type: 'stash', message: 'Half done', untracked: true } as const;
const list = async (test: TestRepo) => (await test.service.state()).stashes;

/** A repository with stashes called “first”, “second” and “third”, the last one on top. */
async function withStashes() {
  const test = await TestRepo.create();
  for (const name of ['first', 'second', 'third']) {
    await test.write(`${name}.txt`, `${name}\n`);
    await test.git('stash', 'push', '--quiet', '--include-untracked', '--message', name);
  }
  return test;
}

describe('a stash', () => {
  it('comes back from the middle of the list, and undo puts it back in the same place', async () => {
    const test = await withStashes();
    const stashes = await list(test);
    expect(stashes.map(({ name }) => name)).toEqual(['third', 'second', 'first']);
    await roundTrip(test, { type: 'applyStash', stash: stashes[1]!.oid, keep: false });
    expect((await list(test)).map(({ name }) => name)).toEqual(['third', 'first']);
    expect(await test.read('second.txt')).toBe('second\n');
  });

  it('can stay in the list', async () => {
    const test = await withStashes();
    const stashes = await list(test);
    await roundTrip(test, { type: 'applyStash', stash: stashes[2]!.oid, keep: true });
    expect(await list(test)).toEqual(stashes);
  });

  it('shows its files and can be deleted and recovered, even as the only one', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await test.performOk(stash);
    const [saved] = await list(test);
    const request = { type: 'dropStash', stash: saved!.oid } as const;
    const planned = await test.plan(request);
    expect(planned.ok && planned.plan.files?.paths.sort()).toEqual(['folder/untracked.txt', 'staged.txt', 'tracked.txt']);
    await roundTrip(test, request);
    expect(await list(test)).toEqual([]);
    await test.performOk({ type: 'undo' });
    await test.git('gc', '--quiet', '--prune=now');
    await test.performOk({ type: 'applyStash', stash: saved!.oid, keep: false });
    expect(await test.read('folder/untracked.txt')).toBe('untracked\n');
  });
});
