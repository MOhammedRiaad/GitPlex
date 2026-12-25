import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';
import { roundTrip } from '../helpers/roundTrip';

const combine = (commit: string, message = 'All of it') => ({ type: 'combineCommits' as const, commit, message });
const tree = (test: TestRepo, revision = 'HEAD') => test.git('rev-parse', `${revision}^{tree}`);

async function threeCommits() {
  const test = await TestRepo.create();
  const root = await test.git('rev-parse', 'HEAD');
  const first = await test.commitFile('a.txt', '1\n', 'First');
  await test.commitFile('b.txt', '1\n', 'Second');
  await test.commitFile('a.txt', '2\n', 'Third');
  return { test, root, first };
}

describe('combining commits', () => {
  it('makes one with all the changes, leaves files alone, and can be undone', async () => {
    const { test, root, first } = await threeCommits();
    await test.write('a.txt', 'edited\n');
    await test.write('new.txt', 'new\n');
    const [before, status, date] = [await tree(test), await test.git('status', '--porcelain'), await test.git('log', '-1', '--format=%at', first)];
    const message = 'Add things\n\n# not a comment\n- one\n- two';
    expect(await test.plan(combine(first, message))).toMatchObject({
      plan: { risk: 'caution', warnings: [], commits: { total: 3 }, summary: expect.stringContaining('Turns 3 commits into a single one') },
    });
    await roundTrip(test, combine(first, message));
    expect(await tree(test)).toBe(before);
    expect(await test.git('rev-parse', 'HEAD^')).toBe(root);
    expect(await test.git('log', '-1', '--format=%B')).toBe(message);
    expect(await test.git('log', '-1', '--format=%at')).toBe(date);
    expect(await test.git('status', '--porcelain')).toBe(status);
  });

  it('works from the first commit of the project', async () => {
    const { test, root } = await threeCommits();
    const before = await tree(test);
    await roundTrip(test, combine(root));
    expect(await test.git('rev-list', '--count', 'HEAD')).toBe('1');
    expect(await tree(test)).toBe(before);
  });

  it('works across a merge, and from one', async () => {
    const { test, first } = await threeCommits();
    await test.git('switch', '--quiet', '-c', 'side', first);
    const side = await test.commitFile('side.txt', '1\n', 'Side');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
    const merge = await test.git('rev-parse', 'HEAD');
    await test.commitFile('c.txt', '1\n', 'Last');
    const before = await tree(test);
    expect(await test.plan(combine(side))).toMatchObject({ ok: false, problem: 'That commit came in with a merge.' });
    expect(await test.plan(combine(first))).toMatchObject({ plan: { commits: { total: 6 }, warnings: ['“side” keeps the old commits.'] } });
    await test.performOk(combine(merge, 'Merge and more'));
    expect(await test.git('log', '-1', '--format=%P')).toContain(side);
    expect(await tree(test)).toBe(before);
    await test.performOk({ type: 'undo' });
    await test.performOk(combine(first));
    expect(await tree(test)).toBe(before);
    expect(await test.git('log', '-1', '--format=%P')).toBe(await test.git('rev-parse', `${first}^`));
  });

  it('warns about commits on a remote, other people, and other branches', async () => {
    const { local } = await TestRepo.withRemote();
    const first = await local.commitFile('a.txt', '1\n', 'First');
    await local.write('a.txt', '2\n');
    await local.git('commit', '--quiet', '-am', 'Theirs', '--author=Grace <grace@example.com>');
    await local.git('branch', 'old');
    await local.git('push', '--quiet');
    const mine = await local.commitFile('a.txt', '3\n', 'Mine');
    await local.commitFile('a.txt', '4\n', 'Mine too');
    expect(await local.plan(combine(mine))).toMatchObject({ plan: { warnings: [] } });
    expect(await local.plan(combine(first))).toMatchObject({
      plan: { warnings: [expect.stringContaining('already on a remote'), expect.stringContaining('although Grace made some'), '“old” keeps the old commits.'] },
    });
  });

  it('doesn’t run checks again, and goes back when Git can’t commit', async () => {
    const { test, first } = await threeCommits();
    await test.write('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    await test.write('.git/hooks/commit-msg', '#!/bin/sh\nexit 1\n');
    await test.performOk(combine(first));
    await test.performOk({ type: 'undo' });
    await test.git('config', 'commit.gpgSign', 'true');
    await test.git('config', 'gpg.program', 'no-such-program');
    await test.write('a.txt', 'edited\n');
    const before = await test.fingerprint();
    expect(await test.perform(combine(first))).toMatchObject({ status: 'failed' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('works without a branch', async () => {
    const { test, first } = await threeCommits();
    await test.git('switch', '--quiet', '--detach');
    await roundTrip(test, combine(first));
    expect(await test.git('rev-list', '--count', 'main')).toBe('4');
  });

  it('refuses what can’t work', async () => {
    const { test, root, first } = await threeCommits();
    const head = await test.git('rev-parse', 'HEAD');
    expect(await test.plan(combine(head))).toMatchObject({ ok: false, problem: expect.stringContaining('That’s your latest commit') });
    expect(await test.plan(combine(first, '  \n'))).toMatchObject({ ok: false, problem: 'Write a commit message first.' });
    expect(await test.plan(combine('0'.repeat(40)))).toMatchObject({ ok: false, problem: 'That commit wasn’t found.' });
    await test.write('b.txt', 'staged\n');
    await test.git('add', 'b.txt');
    expect(await test.plan(combine(first))).toMatchObject({ ok: false, problem: expect.stringContaining('You have staged changes') });
    await test.git('reset', '--quiet', '--hard');
    await test.git('switch', '--quiet', '-c', 'other', root);
    expect(await test.plan(combine(first))).toMatchObject({ ok: false, problem: 'That commit isn’t part of the current branch.' });
    const added = await test.commitFile('x.txt', '1\n', 'Add');
    await test.git('revert', '--no-edit', 'HEAD');
    expect(await test.plan(combine(added))).toMatchObject({ ok: false, problem: expect.stringContaining('cancel each other out') });
  });
});
