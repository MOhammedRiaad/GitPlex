import { describe, expect, it } from 'vitest';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { MAX_FILE_SIZE, TestRepo } from '../helpers/testRepo';

const stash = { type: 'stash', message: 'Half done', untracked: true } as const;
const list = async (test: TestRepo) => (await test.service.state()).stashes;

describe('stashing', () => {
  it('puts every kind of change aside, and undo and redo are exact', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await roundTrip(test, stash);
    expect(await list(test)).toMatchObject([{ name: 'Half done', branch: 'main' }]);
    expect(await test.read('folder/untracked.txt')).toBeNull();
    expect((await test.service.state()).unstaged).toEqual([]);
  });

  it('can leave new files where they are', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await test.performOk({ type: 'stash', message: '', untracked: false });
    expect(await list(test)).toMatchObject([{ name: null, branch: 'main' }]);
    expect(await test.read('folder/untracked.txt')).toBe('untracked\n');
    expect(await test.read('tracked.txt')).toBe('one\n');
  });

  it('never offers an undo that would lose a large file', async () => {
    const test = await TestRepo.create();
    const big = 'x'.repeat(MAX_FILE_SIZE + 1);
    await test.write('big.bin', big);
    const planned = await test.plan(stash);
    expect(planned).toMatchObject({ ok: true, plan: { undo: { available: false } } });
    expect((await test.performOk(stash)).undoable).toBe(false);
    expect((await test.service.state()).undo).toBeNull();
    const [saved] = await list(test);
    await test.performOk({ type: 'applyStash', stash: saved!.oid, keep: false });
    expect(await test.read('big.bin')).toBe(big);
  });

  it('leaves a repository inside this one alone', async () => {
    const test = await TestRepo.create();
    await test.write('nested/file.txt', 'mine\n');
    await test.git('init', '--quiet', 'nested');
    expect(await test.plan(stash)).toMatchObject({ ok: false });
    await test.write('README.md', 'edited\n');
    await test.performOk(stash);
    expect(await test.read('nested/file.txt')).toBe('mine\n');
    expect(await test.read('nested/.git/HEAD')).not.toBeNull();
    await test.performOk({ type: 'undo' });
    expect(await test.read('README.md')).toBe('edited\n');
  });
});
