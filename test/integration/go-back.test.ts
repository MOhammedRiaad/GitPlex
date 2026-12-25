import { utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';
import { roundTrip } from '../helpers/roundTrip';

const back = (commit: string, message = 'Go back') => ({ type: 'goBack' as const, commit, message });
const tree = (test: TestRepo, revision = 'HEAD') => test.git('rev-parse', `${revision}^{tree}`);

/** `old` has a file that’s deleted since, one that changed, and a file where there’s a folder now. */
async function history() {
  const test = await TestRepo.create();
  await test.commitFile('gone.txt', 'gone\n');
  await test.commitFile('same.txt', 'same\n');
  await test.commitFile('place', 'a file\n');
  const old = await test.commitFile('a.txt', 'old\n', 'Good version');
  await test.git('rm', '--quiet', 'gone.txt', 'place');
  await test.commitFile('place/inside.txt', 'in a folder\n', 'Newer');
  await test.commitFile('a.txt', 'new\n', 'Newest');
  return { test, old };
}

describe('going back to an earlier version', () => {
  it('makes a new commit with the old files, and can be undone', async () => {
    const { test, old } = await history();
    const head = await test.git('rev-parse', 'HEAD');
    expect(await test.plan(back(old))).toMatchObject({
      plan: {
        risk: 'safe',
        warnings: [],
        commits: { total: 2 },
        files: { paths: ['a.txt', 'gone.txt', 'place', 'place/inside.txt'] },
        steps: [{ args: ['reset', '--quiet', '--keep', old] }, { args: ['reset', '--quiet', '--soft', head] }, { args: expect.arrayContaining(['commit']) }],
      },
    });
    await roundTrip(test, back(old));
    expect(await tree(test)).toBe(await tree(test, old));
    expect(await test.git('rev-parse', 'HEAD^')).toBe(head);
    expect(await test.read('place')).toBe('a file\n');
    expect(await test.git('status', '--porcelain')).toBe('');
    expect(await test.plan(back(old))).toMatchObject({ ok: false, problem: expect.stringContaining('already has the same files') });
  });

  it('keeps edits in other files', async () => {
    const { test, old } = await history();
    await test.write('same.txt', 'edited\n');
    await test.write('new.txt', 'new\n');
    await roundTrip(test, back(old));
    expect(await test.git('status', '--porcelain')).toBe(' M same.txt\n?? new.txt'.trimStart().replace(/^M/, ' M'));
    expect(await test.read('same.txt')).toBe('edited\n');
  });

  it('refuses when it would replace edits, new files or a folder of them', async () => {
    const { test, old } = await history();
    const replaces = (names: string) => ({ ok: false, problem: `You have changes in ${names}, which this would replace.` });
    await test.write('a.txt', 'edited\n');
    await test.write('gone.txt', 'my own\n');
    expect(await test.plan(back(old))).toMatchObject(replaces('a.txt, gone.txt'));
    await test.git('restore', 'a.txt');
    await test.remove('gone.txt');
    await test.write('gone.txt/deep.txt', 'my own\n');
    expect(await test.plan(back(old))).toMatchObject(replaces('gone.txt'));
    await test.remove('gone.txt');
    await test.write('place/mine.txt', 'my own\n');
    expect(await test.plan(back(old))).toMatchObject(replaces('place'));
  });

  it('keeps a copy of ignored files that it replaces', async () => {
    const { test, old } = await history();
    await test.commitFile('.gitignore', 'gone.txt\n');
    await test.write('gone.txt', 'secret\n');
    const planned = await test.plan(back(old));
    expect(planned).toMatchObject({ plan: { risk: 'caution', warnings: [expect.stringContaining('This replaces gone.txt, which Git ignores here')] } });
    const result = await test.perform(back(old));
    // Before 2.34, Git refuses to replace them.
    if (result.status === 'done') {
      expect(await test.read('gone.txt')).toBe('gone\n');
      await test.performOk({ type: 'undo' });
    }
    expect(await test.read('gone.txt')).toBe('secret\n');
  });

  it('works across a merge', async () => {
    const { test, old } = await history();
    await test.git('switch', '--quiet', '-c', 'side', old);
    const side = await test.commitFile('side.txt', '1\n', 'Side');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
    await test.performOk(back(old));
    expect(await tree(test)).toBe(await tree(test, old));
    await test.performOk(back(side));
    expect(await tree(test)).toBe(await tree(test, side));
  });

  it('isn’t confused by files that were only saved again', async () => {
    const { test, old } = await history();
    const touch = async (path: string) => utimes(join(test.root, path), new Date(), new Date(Date.now() + 60_000));
    await touch('a.txt');
    await test.performOk(back(old));
    await test.performOk({ type: 'undo' });
    await touch('a.txt');
    await test.performOk({ type: 'moveBranch', commit: old, keep: 'uncommitted' });
    expect(await test.read('a.txt')).toBe('old\n');
  });

  it('puts everything back when Git can’t commit', async () => {
    const { test, old } = await history();
    await test.git('config', 'commit.gpgSign', 'true');
    await test.git('config', 'gpg.program', 'no-such-program');
    await test.write('same.txt', 'edited\n');
    await test.write('new.txt', 'new\n');
    const before = await test.fingerprint();
    expect(await test.perform(back(old))).toMatchObject({ status: 'failed' });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).undo).toBeNull();
  });

  it('refuses what can’t work', async () => {
    const { test, old } = await history();
    const head = await test.git('rev-parse', 'HEAD');
    expect(await test.plan(back(head))).toMatchObject({ ok: false, problem: 'That’s the version you have now.' });
    expect(await test.plan(back(old, ' '))).toMatchObject({ ok: false, problem: 'Write a commit message first.' });
    expect(await test.plan(back('0'.repeat(40)))).toMatchObject({ ok: false, problem: 'That commit wasn’t found.' });
    await test.write('same.txt', 'staged\n');
    await test.git('add', 'same.txt');
    expect(await test.plan(back(old))).toMatchObject({ ok: false, problem: expect.stringContaining('You have staged changes') });
    await test.git('reset', '--quiet', '--hard', old);
    expect(await test.plan(back(head))).toMatchObject({ ok: false, problem: 'That commit isn’t part of the current branch.' });
  });
});
