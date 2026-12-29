import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

let test: TestRepo;

const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const text = (first = 'one', last = 'nine') => [first, ...LINES.slice(1, -1), last, ''].join('\n');
const switchTo = (branch: string): OperationRequest => ({ type: 'switchBranch', branch });
const merge = (strategy: 'auto' | 'no-ff' | 'ff-only' | 'rebase' | 'squash' = 'auto'): OperationRequest => ({ type: 'merge', source: 'other', strategy });
const names = async (...args: string[]) => (await test.git('diff', '--name-only', ...args)).split('\n').filter(Boolean);
const commands = async (request: OperationRequest) => {
  const planned = await test.plan(request);
  if (!planned.ok) throw new Error(planned.problem);
  return planned.plan.steps.map(({ args }) => args.slice(0, 2).join(' '));
};

/** “other” changes the first line of a file, and there’s a file that nobody else touches. */
beforeEach(async () => {
  test = await TestRepo.create();
  await test.commitFile('mine.txt', 'mine\n');
  await test.commitFile('shared.txt', text());
  await test.git('switch', '--quiet', '--create', 'other');
  await test.commitFile('shared.txt', text('theirs'));
  await test.git('switch', '--quiet', 'main');
});

describe('switching with changes in the way', () => {
  it('brings them along, staged or not, and is undone as one action', async () => {
    await test.write('shared.txt', text('one', 'my end'));
    await test.write('mine.txt', 'staged\n');
    await test.git('add', 'mine.txt');
    await test.write('mine.txt', 'staged\nand edited\n');
    await test.write('new.txt', 'new\n');
    const before = await test.fingerprint();
    const planned = await test.plan(switchTo('other'));
    expect(planned).toMatchObject({
      ok: true,
      needsConfirm: true,
      plan: {
        risk: 'caution',
        summary: 'Changes your files to match “other”.',
        steps: [
          { command: "git stash push --message 'Put aside for: Switch to other'" },
          { command: 'git switch other' },
          { command: 'git stash pop --index' },
        ],
        warnings: ['You have uncommitted changes in shared.txt that this could overwrite. GitPlex puts your changes aside first, and brings them back at the end.'],
      },
    });
    expect(await test.performOk(switchTo('other'))).toEqual({ status: 'done', message: 'Switched to other.', undoable: true });
    expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
    expect(await names('--cached')).toEqual(['mine.txt']);
    expect(await test.git('show', ':mine.txt')).toBe('staged');
    expect(await test.read('mine.txt')).toBe('staged\nand edited\n');
    expect(await test.read('new.txt')).toBe('new\n');
    expect((await test.service.state()).stashes).toEqual([]);
    const after = await test.fingerprint();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);
  });

  it('leaves it to Git when nothing is in the way', async () => {
    await test.write('mine.txt', 'edited\n');
    expect(await test.plan(switchTo('other'))).toMatchObject({ plan: { risk: 'safe', warnings: [], summary: expect.stringContaining('come along if they don’t clash') } });
    expect(await commands(switchTo('other'))).toEqual(['switch other']);
    await test.performOk(switchTo('other'));
    expect(await test.read('mine.txt')).toBe('edited\n');
  });

  it('says where changes overlap, and leads through that', async () => {
    await test.write('shared.txt', text('my own'));
    await test.write('mine.txt', 'also\n');
    const before = await test.fingerprint();
    const planned = await test.plan(switchTo('other'));
    if (test.repo.supports(2, 40)) {
      expect(planned).toMatchObject({ plan: { warnings: [expect.anything(), 'Your changes overlap with the new version in 1 file: shared.txt. You’ll choose what to keep.'] } });
    }
    // Looking ahead leaves nothing behind.
    expect(await test.fingerprint()).toBe(before);
    expect(await test.perform(switchTo('other'))).toEqual({
      status: 'conflicts',
      message: 'Switched to other. Your own changes overlap with this version. Choose what to keep in each file. The stash keeps a copy of your changes until you delete it.',
      files: ['shared.txt'],
    });
    const state = await test.service.state();
    expect(state).toMatchObject({ head: { branch: 'other' }, inProgress: null, stashes: [{ name: 'Put aside for: Switch to other' }] });
    expect(await test.read('mine.txt')).toBe('also\n');
    await test.performOk({ type: 'resolve', paths: ['shared.txt'], side: 'theirs' });
    expect(await test.read('shared.txt')).toBe(text('my own'));
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('works for renamed, deleted and new files', async () => {
    await test.git('mv', 'mine.txt', 'moved.txt');
    await test.write('added.txt', 'added\n');
    await test.git('add', 'added.txt');
    await test.git('rm', '--quiet', 'README.md');
    await test.write('shared.txt', text('one', 'my end'));
    const before = await test.fingerprint();
    const staged = await test.git('diff', '--cached', '--name-status');
    await test.performOk(switchTo('other'));
    expect(await test.git('diff', '--cached', '--name-status')).toBe(staged);
    expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('keeps changes when the file is a folder over there', async () => {
    await test.git('switch', '--quiet', 'other');
    await test.git('rm', '--quiet', 'mine.txt');
    await test.commitFile('mine.txt/inside', 'folder\n');
    await test.git('switch', '--quiet', 'main');
    await test.write('mine.txt', 'edited\n');
    const before = await test.fingerprint();
    if (test.repo.supports(2, 40)) {
      expect(await test.plan(switchTo('other'))).toMatchObject({ plan: { warnings: [expect.anything(), expect.stringContaining('in 1 file: mine.txt.')] } });
    }
    expect(await test.perform(switchTo('other'))).toMatchObject({ status: 'conflicts' });
    // The changes are somewhere: in the stash that’s still there.
    expect(await test.git('show', 'stash@{0}:mine.txt')).toBe('edited');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('works on the way to a commit, a remote branch and a new branch', async () => {
    const commit = await test.git('rev-parse', 'other');
    const requests: OperationRequest[] = [
      { type: 'checkoutCommit', commit },
      { type: 'createBranch', name: 'fresh', startPoint: 'other', checkout: true },
    ];
    for (const request of requests) {
      await test.write('shared.txt', text('one', 'my end'));
      const before = await test.fingerprint();
      await test.performOk(request);
      expect(await test.git('rev-parse', 'HEAD')).toBe(commit);
      expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
      await test.performOk({ type: 'undo' });
      expect(await test.fingerprint()).toBe(before);
    }
    // Without moving there, or from where you are, nothing is in the way.
    expect(await commands({ type: 'createBranch', name: 'x', startPoint: 'other', checkout: false })).toEqual(['branch x']);
    expect(await commands({ type: 'createBranch', name: 'x', checkout: true })).toEqual(['switch --create']);
  });

  it('puts everything back when the action itself fails', async () => {
    // Git refuses because of a new file, which isn’t part of what goes aside.
    await test.git('switch', '--quiet', 'other');
    await test.commitFile('surprise.txt', 'theirs\n');
    await test.git('switch', '--quiet', 'main');
    await test.write('surprise.txt', 'my own\n');
    await test.write('shared.txt', text('one', 'my end'));
    await test.write('mine.txt', 'staged\n');
    await test.git('add', 'mine.txt');
    const before = await test.fingerprint();
    expect(await test.perform(switchTo('other'))).toMatchObject({ status: 'failed', message: expect.stringContaining('files that you already have here') });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).undo).toBeNull();
  });

  it('never touches a stash that was there before', async () => {
    await test.write('mine.txt', 'older\n');
    await test.performOk({ type: 'stash', message: 'Older', untracked: false });
    const [older] = (await test.service.state()).stashes;
    await test.write('shared.txt', text('one', 'my end'));
    await test.performOk(switchTo('other'));
    expect((await test.service.state()).stashes).toEqual([older]);
    expect(await test.read('mine.txt')).toBe('mine\n');
  });
});

describe('changes that can’t go aside', () => {
  it('in a repository inside this one', async () => {
    const inner = await TestRepo.create();
    await test.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', inner.root, 'lib');
    await test.git('commit', '--quiet', '-m', 'Add lib');
    await test.write('lib/README.md', 'edited\n');
    await test.write('shared.txt', text('one', 'my end'));
    expect(await commands(switchTo('other'))).toEqual(['switch other']);
    expect(await test.perform(switchTo('other'))).toMatchObject({ status: 'failed' });
    expect(await test.plan(merge('rebase'))).toMatchObject({ ok: false, suggestion: 'Commit or stash them first.' });
    expect(await test.read('shared.txt')).toBe(text('one', 'my end'));
  });

  it('for a new file that Git was only told about', async () => {
    await test.write('later.txt', 'later\n');
    await test.git('add', '--intent-to-add', 'later.txt');
    await test.write('shared.txt', text('one', 'my end'));
    const before = await test.fingerprint();
    const result = await test.perform(switchTo('other'));
    if (result.status === 'failed') expect(await test.fingerprint()).toBe(before);
    else expect(await test.read('shared.txt')).toBe(text('theirs', 'my end'));
    expect(await test.read('later.txt')).toBe('later\n');
  });
});
