import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest, RebaseAction } from '../../src/shared/types';
import { versionAtLeast } from '../../src/core/git/parsers';
import { GitRunner } from '../../src/core/git/runner';
import { TestRepo } from '../helpers/testRepo';

const [major, minor] = await new GitRunner().version('.');
let test: TestRepo;
let ids: string[];

beforeEach(async () => {
  test = await TestRepo.create();
  ids = [];
  for (const name of ['one', 'two', 'three']) ids.push(await test.commitFile(`${name}.txt`, `${name}\n`, name));
});

const request = (...actions: RebaseAction[]): OperationRequest => ({
  type: 'rebase',
  base,
  items: ids.map((commit, index) => ({ commit, action: actions[index] ?? 'pick' })),
});
let base = '';
beforeEach(async () => {
  base = await test.git('rev-parse', `${ids[0]}~1`);
});
const subjects = async () => (await test.git('log', '--reverse', '--format=%s')).split('\n').slice(1);
const filesOf = (revision: string) => test.git('show', '--format=', '--name-only', revision);

describe('stopping at a commit to change it', () => {
  it('says what will happen', async () => {
    expect(await test.plan(request('edit'))).toMatchObject({
      ok: true,
      needsConfirm: true,
      plan: {
        summary: expect.stringContaining('stops at 1 commit so that you can change it'),
        confirmLabel: 'Start',
        todo: [expect.stringMatching(/^edit [0-9a-f]{7} one$/), expect.stringMatching(/^pick /), expect.stringMatching(/^pick /)],
      },
    });
  });

  it('puts changes into the commit, and undoes the whole thing at once', async () => {
    const before = await test.fingerprint();
    expect(await test.performOk(request('edit'))).toEqual({
      status: 'done',
      message: 'Stopped at “one”. Change your files, then continue in the sidebar.',
      undoable: false,
    });
    expect(await test.service.state()).toMatchObject({ inProgress: 'rebase', editing: { subject: 'one', moved: false }, conflicted: [] });
    expect(await test.read('two.txt')).toBeNull();
    await test.write('one.txt', 'one, better\n');
    expect(await test.performOk({ type: 'continue' })).toMatchObject({ message: 'Rewrote your commits.', undoable: true });
    expect(await subjects()).toEqual(['one', 'two', 'three']);
    expect(await test.git('show', 'HEAD~2:one.txt')).toBe('one, better');
    expect(await test.git('status', '--porcelain')).toBe('');
    expect((await test.service.state()).editing).toBeUndefined();
    const after = await test.fingerprint();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);
  });

  it('adds only what’s staged, such as a new file, and keeps others out of it', async () => {
    await test.performOk(request('pick', 'edit'));
    await test.write('extra.txt', 'extra\n');
    await test.write('note.txt', 'mine\n');
    await test.performOk({ type: 'stage', paths: ['extra.txt'] });
    await test.performOk({ type: 'continue' });
    expect(await filesOf('HEAD~1')).toBe('extra.txt\ntwo.txt');
    expect(await test.git('status', '--porcelain')).toBe('?? note.txt');
  });

  it('leaves new files alone when nothing is staged', async () => {
    await test.write('note.txt', 'mine\n');
    await test.performOk(request('edit'));
    await test.write('one.txt', 'changed\n');
    await test.performOk({ type: 'continue' });
    expect(await filesOf('HEAD~2')).toBe('one.txt');
    expect(await test.git('status', '--porcelain')).toBe('?? note.txt');
  });

  it('goes on without changes', async () => {
    await test.performOk(request('edit', 'drop'));
    await test.performOk({ type: 'continue' });
    expect(await subjects()).toEqual(['one', 'three']);
  });

  it('stops again at the next one', async () => {
    await test.performOk(request('edit', 'pick', 'edit'));
    await test.write('one.txt', '1\n');
    expect(await test.performOk({ type: 'continue' })).toMatchObject({ message: expect.stringContaining('Stopped at “three”'), undoable: false });
    await test.write('three.txt', '3\n');
    await test.performOk({ type: 'continue' });
    expect(await test.git('show', 'HEAD:three.txt')).toBe('3');
    expect(await test.git('show', 'HEAD:one.txt')).toBe('1');
  });

  it('works for the first commit of a project', async () => {
    ids = (await test.git('rev-list', '--reverse', 'HEAD')).split('\n');
    await test.performOk({ type: 'rebase', base: null, items: ids.map((commit, index) => ({ commit, action: index === 0 ? 'edit' : 'pick' })) });
    await test.write('README.md', 'better\n');
    await test.performOk({ type: 'continue' });
    expect(await test.git('show', 'HEAD~3:README.md')).toBe('better');
  });

  it('keeps a message that starts with a number sign', async () => {
    ids.push(await test.commitFile('four.txt', '4\n', 'Four\n\n#12 is fixed'));
    await test.performOk({ ...request('pick', 'pick', 'pick', 'edit') });
    await test.write('four.txt', 'four\n');
    await test.performOk({ type: 'continue' });
    expect(await test.git('log', '-1', '--format=%B')).toBe('Four\n\n#12 is fixed');
  });

  describe('with a commit in between', () => {
    beforeEach(() => test.performOk(request('edit')));

    it('adds one after it', async () => {
      const before = (await test.service.state()).undo;
      await test.write('between.txt', 'x\n');
      await test.performOk({ type: 'commit', message: 'Between', amend: false, all: true });
      expect((await test.service.state()).editing).toEqual({ subject: 'one', moved: true });
      expect((await test.service.state()).undo?.id).toBe(before?.id);
      await test.performOk({ type: 'continue' });
      expect(await subjects()).toEqual(['one', 'Between', 'two', 'three']);
      await test.performOk({ type: 'undo' });
      expect(await test.git('rev-parse', 'HEAD')).toBe(ids[2]);
      expect(await test.read('between.txt')).toBeNull();
    });

    it('asks to commit later changes, instead of letting Git stop there', async () => {
      await test.write('between.txt', 'x\n');
      await test.performOk({ type: 'commit', message: 'Between', amend: false, all: true });
      await test.write('between.txt', 'y\n');
      expect(await test.plan({ type: 'continue' })).toEqual({
        ok: false,
        problem: 'You have changes that aren’t in a commit.',
        suggestion: 'Commit or discard them, then continue.',
      });
    });

    it('lets the message change too', async () => {
      await test.performOk({ type: 'commit', message: 'One, renamed', amend: true, all: false });
      await test.performOk({ type: 'continue' });
      expect(await subjects()).toEqual(['One, renamed', 'two', 'three']);
    });
  });

  it('refuses a mix of staged and other changes, which Git wouldn’t go on with', async () => {
    await test.performOk(request('edit'));
    await test.write('one.txt', '1\n');
    await test.performOk({ type: 'stage', paths: ['one.txt'] });
    await test.write('README.md', 'changed\n');
    expect(await test.plan({ type: 'continue' })).toMatchObject({ ok: false, problem: 'Some of your changes are staged, and some aren’t.' });
  });

  it('doesn’t offer to skip, because Git would throw the changes away', async () => {
    await test.performOk(request('edit'));
    await test.write('one.txt', 'precious\n');
    expect(await test.plan({ type: 'skip' })).toMatchObject({ ok: false, suggestion: 'Continue without changes, or abort the rebase.' });
    expect(await test.read('one.txt')).toBe('precious\n');
  });

  it('goes back when it’s aborted, and Recover still has the changes', async () => {
    const before = await test.fingerprint();
    await test.performOk(request('edit'));
    await test.write('one.txt', 'precious\n');
    expect(await test.plan({ type: 'abort' })).toMatchObject({ ok: true, plan: { summary: expect.stringContaining('Changes you made in the meantime') } });
    await test.performOk({ type: 'abort' });
    expect(await test.fingerprint()).toBe(before);
    const [entry] = (await test.service.recovery()).entries;
    await test.performOk({ type: 'restoreFiles', entry: entry!.id, paths: ['one.txt'] });
    expect(await test.read('one.txt')).toBe('precious\n');
  });

  it('can be undone in the middle', async () => {
    const before = await test.fingerprint();
    await test.performOk(request('edit'));
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).inProgress).toBeNull();
  });

  it('shows conflicts that the change causes in a newer commit', async () => {
    ids.push(await test.commitFile('one.txt', 'one\nmore\n', 'More'));
    await test.performOk(request('edit'));
    await test.write('one.txt', 'something else\n');
    expect(await test.perform({ type: 'continue' })).toMatchObject({ status: 'conflicts', files: ['one.txt'] });
    expect((await test.service.state()).editing).toBeUndefined();
    await test.performOk({ type: 'resolve', paths: ['one.txt'], side: 'theirs' });
    await test.performOk({ type: 'continue' });
    expect(await test.git('show', 'HEAD:one.txt')).toBe('one\nmore');
  });

  it('doesn’t take a conflict in such a commit for a stop', async () => {
    const first = await test.commitFile('one.txt', 'one\nx\n', 'X');
    const second = await test.commitFile('one.txt', 'one\nx\ny\n', 'Y');
    const items = [...ids, second, first].map((commit) => ({ commit, action: commit === second ? ('edit' as const) : ('pick' as const) }));
    expect(await test.perform({ type: 'rebase', base, items })).toMatchObject({ status: 'conflicts' });
    expect((await test.service.state()).editing).toBeUndefined();
  });

  it('refuses other actions until it’s done', async () => {
    await test.performOk(request('edit'));
    for (const operation of [{ type: 'uncommit' }, { type: 'createBranch', name: 'x', checkout: true }] as const) {
      expect(await test.plan(operation)).toMatchObject({ ok: false, problem: 'A rebase is in progress.' });
    }
  });

  it('works for a rebase that was started in a terminal', async () => {
    // macOS needs the ending for the copy that `-i` keeps.
    const editor = `sed -i.bak "1s/pick/edit/"`;
    await test.runner.run(test.root, ['rebase', '--interactive', base], { env: { GIT_SEQUENCE_EDITOR: editor } });
    expect((await test.service.state()).editing).toEqual({ subject: 'one', moved: false });
    await test.write('one.txt', 'one, better\n');
    await test.performOk({ type: 'continue' });
    expect(await test.git('show', 'HEAD~2:one.txt')).toBe('one, better');
  });

  it.runIf(versionAtLeast([major, minor, 0], 2, 38))('takes branches along with the change', async () => {
    await test.git('branch', 'part', ids[1]!);
    await test.performOk({ ...request('edit'), along: true } as OperationRequest);
    await test.write('one.txt', 'one, better\n');
    await test.performOk({ type: 'continue' });
    expect(await test.git('rev-parse', 'part')).toBe(await test.git('rev-parse', 'HEAD~1'));
    expect(await test.git('show', 'part:one.txt')).toBe('one, better');
  });
});
