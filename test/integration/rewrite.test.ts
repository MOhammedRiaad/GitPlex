import { describe, expect, it } from 'vitest';
import { readRewrite } from '../../src/core/git/rewrite';
import type { RewritePair } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const text = (changes: Record<number, string> = {}) => Array.from({ length: 30 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`).join('\n') + '\n';
const short = ({ kind, before, after, parts }: RewritePair) =>
  [kind, before?.subject ?? '', after?.subject ?? '', ...parts.map(({ path, lines, binary }) => `${path}: ${binary ? 'other' : lines.map(({ side, text: line }) => `${side} ${line}`).join(', ')}`)];
const compare = async (test: TestRepo, left: string, right: string) => {
  const result = await readRewrite(test.repo, { left, right });
  return { ...result, pairs: result.pairs.map(short) };
};
const save = async (test: TestRepo, message: string) => {
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', message);
};

describe('two versions of the same commits', () => {
  it('are compared one by one, newest first', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', text());
    await test.write('picture', Buffer.from([0, 1]));
    await save(test, 'Picture');
    await test.git('branch', 'base');
    // What people have in their settings doesn’t matter.
    for (const [name, value] of [['diff.noprefix', 'true'], ['color.ui', 'always'], ['log.showSignature', 'true'], ['diff.external', 'false'], ['core.abbrev', '5']] as const) await test.git('config', name, value);
    await test.git('switch', '--quiet', '--create', 'old');
    await test.commitFile('a', text({ 5: 'five' }), 'Same');
    await test.commitFile('a', text({ 5: 'five', 10: 'ten' }), 'Changed | with: 1:  signs');
    await test.commitFile('gone', 'gone\n', 'Dropped');
    await test.write('picture', Buffer.from([0, 2]));
    await save(test, 'New picture');
    await test.commitFile('ü w.txt', 'text\nmore\n', 'Old title');
    await test.commitFile('a', text({ 5: 'five', 10: 'ten', 25: 'late' }), 'Around');
    await test.git('switch', '--quiet', '--create', 'new', 'base');
    await test.commitFile('first', 'first\n', 'Fresh');
    await test.commitFile('a', text({ 5: 'five' }), 'Same');
    await test.commitFile('a', text({ 5: 'five', 10: 'TEN' }), 'Changed | with: 1:  signs');
    await test.write('picture', Buffer.from([0, 3]));
    await save(test, 'New picture');
    await test.commitFile('ü w.txt', 'text\nmore\n', 'New title');
    await test.commitFile('a', text({ 5: 'five', 10: 'TEN', 23: 'near' }), 'Nearby');
    await test.commitFile('a', text({ 5: 'five', 10: 'TEN', 23: 'near', 25: 'late' }), 'Around');
    expect(await compare(test, 'old', 'new')).toEqual({
      tooMany: null,
      merges: false,
      main: null,
      pairs: [
        ['around', 'Around', 'Around'],
        ['added', '', 'Nearby'],
        ['changed', 'Old title', 'New title', 'null: before Old title, after New title'],
        ['changed', 'New picture', 'New picture', 'picture: other'],
        ['gone', 'Dropped', ''],
        ['changed', 'Changed | with: 1:  signs', 'Changed | with: 1:  signs', 'a: before +ten, after +TEN'],
        ['same', 'Same', 'Same'],
        ['added', '', 'Fresh'],
      ],
    });
  });

  it('are different when the same lines change in another file', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', text());
    await test.commitFile('b c', text());
    await test.git('branch', 'base');
    await test.git('switch', '--quiet', '--create', 'old');
    await test.commitFile('a', text({ 5: 'five' }), 'Move');
    await test.git('switch', '--quiet', '--create', 'new', 'base');
    await test.commitFile('b c', text({ 5: 'five' }), 'Move');
    expect((await compare(test, 'old', 'new')).pairs).toEqual([['changed', 'Move', 'Move', 'a: before changes this file', 'b c: after changes this file']]);
  });

  it('leave out what comes from a newer main branch', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', text());
    await test.git('switch', '--quiet', '--create', 'topic');
    await test.commitFile('b', 'b\n', 'Mine');
    const old = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', 'main');
    await test.commitFile('c', 'c\n', 'Theirs 1');
    await test.commitFile('d', 'd\n', 'Theirs 2');
    await test.git('switch', '--quiet', 'topic');
    const done = await test.performOk({ type: 'merge', source: 'main', strategy: 'rebase' });
    expect(done.rewrote).toEqual({ from: old, to: await test.git('rev-parse', 'HEAD') });
    expect(await compare(test, old, 'refs/heads/topic')).toEqual({ tooMany: null, merges: false, main: { name: 'main', commits: 2 }, pairs: [['same', 'Mine', 'Mine']] });
    // The other way around, it’s the older version that lacks them.
    expect(await compare(test, 'topic', old)).toMatchObject({ main: null, pairs: [['same', 'Mine', 'Mine']] });
    const { entries } = await test.service.recovery();
    expect(entries[0]).toMatchObject({ commit: old, after: done.rewrote!.to });
  });

  it('work when the main branch itself was rewritten, or shares nothing', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', text(), 'One');
    await test.commitFile('b', 'b\n', 'Two');
    const old = await test.git('rev-parse', 'HEAD');
    await test.git('commit', '--quiet', '--amend', '-m', 'Two again');
    expect(await compare(test, old, 'main')).toMatchObject({ main: null, pairs: [['changed', 'Two', 'Two again', 'null: before Two, after Two again']] });
    await test.git('checkout', '--quiet', '--orphan', 'island');
    await test.git('commit', '--quiet', '-m', 'Alone');
    // Its only commit adds the same files as one of the others, so Git takes it for a new version of that.
    const apart = (await compare(test, 'main', 'island')).pairs;
    expect(apart.flatMap(([, , after]) => after || [])).toEqual(['Alone']);
    expect(apart).toHaveLength(3);
    expect((await compare(test, 'main', 'main')).pairs).toEqual([]);
    await expect(readRewrite(test.repo, { left: 'main', right: 'nowhere' })).rejects.toThrow('doesn’t exist anymore');
  });

  it('say when there are merges or too many commits', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', 'a\n');
    await test.git('switch', '--quiet', '--create', 'side');
    await test.commitFile('b', 'b\n');
    await test.git('switch', '--quiet', '--create', 'other', 'main');
    await test.commitFile('c', 'c\n');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
    await test.git('switch', '--quiet', '--create', 'more', 'main');
    await test.commitFile('d', 'd\n');
    const result = await compare(test, 'more', 'other');
    expect(result.merges).toBe(true);
    expect(result.pairs.flat()).not.toContain('Merge');
    const stream = Array.from({ length: 201 }, (_, index) => `commit refs/heads/long\ncommitter A <a@b> ${1000 + index} +0000\ndata 1\nx\n${index === 0 ? 'from refs/heads/main\n' : ''}\n`).join('');
    await test.repo.run(['fast-import', '--quiet'], { stdin: stream });
    expect(await compare(test, 'more', 'long')).toMatchObject({ tooMany: 201, pairs: [] });
  });
});

it('only mentions replaced commits after actions that replace some', async () => {
  const test = await TestRepo.create();
  const base = await test.commitFile('a', '1\n', 'One');
  const two = await test.commitFile('b', '1\n', 'Two');
  const three = await test.commitFile('c', '1\n', 'Three');
  const result = await test.performOk({ type: 'rebase', base, items: [{ commit: two, action: 'reword', message: 'Second' }, { commit: three, action: 'pick' }] });
  expect(result.rewrote).toEqual({ from: three, to: await test.git('rev-parse', 'HEAD') });
  expect((await compare(test, three, 'main')).pairs).toEqual([['same', 'Three', 'Three'], ['changed', 'Two', 'Second', 'null: before Two, after Second']]);
  await test.write('d', '1\n');
  await test.performOk({ type: 'stage', paths: ['d'] });
  expect((await test.performOk({ type: 'commit', message: 'Four', amend: false, all: false })).rewrote).toBeUndefined();
  await test.git('branch', 'side', 'HEAD~1');
  expect((await test.performOk({ type: 'merge', source: 'side', strategy: 'auto' }).catch(() => ({ rewrote: undefined }))).rewrote).toBeUndefined();
});
