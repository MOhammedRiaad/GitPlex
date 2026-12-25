import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const move = (commit: string, name = 'topic') => ({ type: 'moveCommits' as const, commit, name });

describe('moving commits to a new branch', () => {
  it('leaves files and uncommitted changes alone, and can be undone', async () => {
    const test = await TestRepo.create();
    const base = await test.commitFile('a.txt', '1\n', 'Base');
    const first = await test.commitFile('a.txt', '2\n', 'First');
    const second = await test.commitFile('b.txt', '1\n', 'Second');
    await test.write('a.txt', 'edited\n');
    await test.write('new.txt', 'new\n');
    await test.write('b.txt', 'staged\n');
    await test.git('add', 'b.txt');
    const before = await test.fingerprint();
    const status = await test.git('status', '--porcelain');
    expect(await test.plan(move(first))).toMatchObject({
      plan: { risk: 'caution', warnings: [], commits: { total: 2, items: [{ subject: 'Second' }, { subject: 'First' }] } },
    });
    await test.performOk(move(first));
    expect(await test.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('topic');
    expect(await test.git('rev-parse', 'main', 'topic')).toBe(`${base}\n${second}`);
    expect(await test.git('status', '--porcelain')).toBe(status);
    const after = await test.fingerprint();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);
  });

  it('warns when a remote has them, and keeps the connection to the remote', async () => {
    const { local } = await TestRepo.withRemote();
    const pushed = await local.commitFile('a.txt', '1\n', 'Pushed');
    await local.git('push', '--quiet');
    const mine = await local.commitFile('a.txt', '2\n', 'Mine');
    expect(await local.plan(move(mine))).toMatchObject({ plan: { warnings: [] } });
    expect(await local.plan(move(pushed))).toMatchObject({ plan: { warnings: [expect.stringContaining('the next pull brings them back')] } });
    await local.performOk(move(mine));
    expect(await local.git('rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');
    expect((await local.service.state()).head.upstream).toBeNull();
  });

  it('moves a merge as a whole, but not commits that came in with it', async () => {
    const test = await TestRepo.create();
    const base = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', '-c', 'side');
    const side = await test.commitFile('side.txt', '1\n', 'Side');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
    const merge = await test.git('rev-parse', 'HEAD');
    expect(await test.plan(move(side))).toMatchObject({ ok: false, problem: 'That commit came in with a merge.' });
    await test.performOk(move(merge));
    expect(await test.git('rev-parse', 'main')).toBe(base);
  });

  it('refuses what can’t work', async () => {
    const test = await TestRepo.create();
    const root = await test.git('rev-parse', 'HEAD');
    const commit = await test.commitFile('a.txt', '1\n');
    expect(await test.plan(move(''))).toMatchObject({ ok: false, problem: 'Choose the first commit to move.' });
    expect(await test.plan(move(root))).toMatchObject({ ok: false, problem: expect.stringContaining('would be empty') });
    expect(await test.plan(move(commit, 'main'))).toMatchObject({ ok: false, problem: expect.stringContaining('already exists') });
    expect(await test.plan(move('0'.repeat(40)))).toMatchObject({ ok: false, problem: 'That commit wasn’t found.' });
    await test.git('switch', '--quiet', '-c', 'older', root);
    expect(await test.plan(move(commit))).toMatchObject({ ok: false, problem: expect.stringContaining('isn’t part of “older”') });
    await test.git('switch', '--quiet', '--detach');
    expect(await test.plan(move(root))).toMatchObject({ ok: false, problem: expect.stringContaining('not on a branch') });
  });
});

describe('the commits offered to move', () => {
  it('start with the oldest that isn’t on the remote', async () => {
    const { local } = await TestRepo.withRemote();
    const { readOlderCommits } = await import('../../src/core/git/olderCommits');
    expect((await readOlderCommits(local.repo)).oldestLocal).toBeNull();
    const first = await local.commitFile('a.txt', '1\n');
    await local.commitFile('a.txt', '2\n');
    expect((await readOlderCommits(local.repo)).oldestLocal).toBe(first);
    await local.git('remote', 'remove', 'origin');
    expect((await readOlderCommits(local.repo)).oldestLocal).toBe(await local.git('rev-parse', 'HEAD'));
  });
});
