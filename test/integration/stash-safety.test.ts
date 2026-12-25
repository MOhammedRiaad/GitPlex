import { describe, expect, it } from 'vitest';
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
  it('survives cleanup while it only exists for undo', async () => {
    const test = await withStashes();
    const [top] = await list(test);
    await test.performOk({ type: 'dropStash', stash: top!.oid });
    await test.git('reflog', 'expire', '--expire=now', '--all', '--expire-unreachable=now');
    await test.git('gc', '--quiet', '--prune=now');
    // Expiring empties the list, because Git keeps stashes in the same kind of log.
    expect(await test.git('cat-file', '-t', top!.oid)).toBe('commit');
  });

  it('predicts and reports conflicts, and undo clears them', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'stashed\n');
    await test.performOk(stash);
    await test.commitFile('README.md', 'committed\n');
    const [saved] = await list(test);
    const request = { type: 'applyStash', stash: saved!.oid, keep: false } as const;
    const before = await test.fingerprint();
    if (test.repo.supports(2, 40)) {
      expect(await test.plan(request)).toMatchObject({ plan: { risk: 'caution', files: { paths: ['README.md'] } } });
    }
    expect(await test.perform(request)).toMatchObject({ status: 'conflicts', files: ['README.md'] });
    expect(await test.service.state()).toMatchObject({
      inProgress: null,
      sides: { ours: 'main', theirs: 'the incoming changes' },
      stashes: [{ oid: saved!.oid }],
    });
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('isn’t touched by undo when stashes changed in a terminal', async () => {
    const test = await withStashes();
    const [top] = await list(test);
    await test.performOk({ type: 'dropStash', stash: top!.oid });
    await test.write('more.txt', 'more\n');
    await test.git('stash', 'push', '--quiet', '--include-untracked');
    expect(await test.plan({ type: 'undo' })).toMatchObject({ ok: false });
    expect(await list(test)).toHaveLength(3);
  });

  it('is refused politely when it’s gone', async () => {
    const test = await withStashes();
    const [top] = await list(test);
    await test.git('stash', 'clear');
    expect(await test.plan({ type: 'applyStash', stash: top!.oid, keep: false })).toMatchObject({ ok: false });
    expect(await test.plan({ type: 'dropStash', stash: top!.oid })).toMatchObject({ ok: false });
  });
});
