import { describe, expect, it } from 'vitest';
import { notedCommits, readNote } from '../../src/core/git/notes';
import { writePatch } from '../../src/core/git/patchFiles';
import { readReleaseNotes } from '../../src/core/git/releaseNotes';
import { RESTORE_REF_PREFIX } from '../../src/core/undo/restorePoints';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const head = (test: TestRepo) => test.git('rev-parse', 'HEAD');
/** The notes and the history of their changes. */
const notesState = async (test: TestRepo) =>
  `${await test.git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/notes')}\n${await test.git('notes', 'list')}`;
const noteOf = async (test: TestRepo, commit: string) => (await readNote(test.repo, commit)).note ?? null;
const set = (commit: string, text: string): OperationRequest => ({ type: 'setNote', commit, text });
const problem = async (test: TestRepo, request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? null : planned.problem;
};
/** Runs, undoes and redoes, checking the notes and everything else at each step. */
async function there(test: TestRepo, request: OperationRequest) {
  const [notes, rest] = [await notesState(test), await test.fingerprint()];
  const done = await test.performOk(request);
  expect(done.undoable).toBe(true);
  const after = await notesState(test);
  expect(after).not.toBe(notes);
  await test.performOk({ type: 'undo' });
  expect(await notesState(test)).toBe(notes);
  expect(await test.fingerprint()).toBe(rest);
  await test.performOk({ type: 'redo' });
  expect(await notesState(test)).toBe(after);
  expect(await test.fingerprint()).toBe(rest);
}

describe('notes on commits', () => {
  it('adds one without changing the commit, with exactly the command shown, and undo and redo work', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    const planned = await test.plan(set(commit, '-n is “fine”, ünï\n# not a comment'));
    expect(planned.ok && planned.plan.steps.map((step) => step.command)).toEqual([`git notes add -f -F - ${commit}`]);
    await there(test, set(commit, '-n is “fine”, ünï\n# not a comment'));
    expect(await noteOf(test, commit)).toBe('-n is “fine”, ünï\n# not a comment\n');
    expect(await head(test)).toBe(commit);
    expect(await notedCommits(test.repo)).toEqual([commit]);
  });

  it('changes one, and undo brings back the old text', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.git('notes', 'add', '-m', 'first', commit);
    await there(test, set(commit, 'second'));
    await test.performOk({ type: 'undo' });
    expect(await noteOf(test, commit)).toBe('first\n');
  });

  it('removes one, and undo brings it back even after Git cleaned up', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.git('notes', 'add', '-m', 'keep me', commit);
    const planned = await test.plan(set(commit, '  \n '));
    expect(planned.ok && planned.plan.steps.map((step) => step.command)).toEqual([`git notes remove ${commit}`]);
    await there(test, set(commit, ''));
    expect(await noteOf(test, commit)).toBeNull();
    await test.git('reflog', 'expire', '--expire=now', '--all');
    await test.git('gc', '--quiet', '--prune=now');
    await test.performOk({ type: 'undo' });
    expect(await noteOf(test, commit)).toBe('keep me\n');
    await test.performOk({ type: 'redo' });
    expect(await noteOf(test, commit)).toBeNull();
  });

  it('refuses to undo when a note changed outside since, and leaves it', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.performOk(set(commit, 'ours'));
    await test.git('notes', 'add', '-f', '-m', 'from the terminal', commit);
    expect(await problem(test, { type: 'undo' })).toContain('changed after this action');
    expect(await noteOf(test, commit)).toBe('from the terminal\n');
  });

  it('refuses to redo over a note that was written after the undo', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.performOk(set(commit, 'ours'));
    await test.performOk({ type: 'undo' });
    await test.git('notes', 'add', '-m', 'newer', commit);
    expect(await problem(test, { type: 'redo' })).not.toBeNull();
    expect(await noteOf(test, commit)).toBe('newer\n');
  });

  it('works for a commit that was pushed, which stays the same', async () => {
    const { local } = await TestRepo.withRemote();
    const commit = await head(local);
    await local.performOk(set(commit, 'reviewed'));
    expect(await head(local)).toBe(commit);
  });

  it('refuses what would change nothing, and unknown commits', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    expect(await problem(test, set(commit, ''))).toBe('This commit has no note.');
    await test.git('notes', 'add', '-m', 'same', commit);
    expect(await problem(test, set(commit, 'same  \n\n'))).toBe('That’s the note it has already.');
    expect(await problem(test, set('1'.repeat(40), 'x'))).toBe('That commit wasn’t found.');
  });

  it('isn’t offered while a merge is under way', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    await test.git('merge', 'other').catch(() => '');
    expect(await problem(test, set(await head(test), 'x'))).toBe('A merge is in progress.');
  });

  it('uses the ref that core.notesRef names', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.git('config', 'core.notesRef', 'refs/notes/review');
    await there(test, set(commit, 'there'));
    expect(await test.git('for-each-ref', '--format=%(refname)', 'refs/notes')).toBe('refs/notes/review');
    expect((await test.service.state()).notes).toBeDefined();
  });

  it('refuses a ref that isn’t below refs/notes, and says why it shows none', async () => {
    const test = await TestRepo.create();
    const commit = await head(test);
    await test.git('config', 'core.notesRef', 'refs/heads/main');
    expect(await problem(test, set(commit, 'x'))).toContain('isn’t below refs/notes/');
    expect((await readNote(test.repo, commit)).noteProblem).toContain('core.notesRef');
    expect(await notedCommits(test.repo)).toEqual([]);
    expect(await head(test)).toBe(commit);
  });

  it('says in the state when they change, and nothing without any', async () => {
    const test = await TestRepo.create();
    expect((await test.service.state()).notes).toBeUndefined();
    await test.performOk(set(await head(test), 'a'));
    const first = (await test.service.state()).notes;
    expect(first).toBeDefined();
    await test.performOk(set(await head(test), 'b'));
    expect((await test.service.state()).notes).not.toBe(first);
    expect((await test.service.state()).refs.map((ref) => ref.name)).toEqual(['main']);
  });

  it('don’t change release notes or patches, whatever the settings', async () => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    const commit = await test.commitFile('a.txt', 'a\n', 'Add a');
    const notes = () => readReleaseNotes(test.repo, { left: null, right: commit });
    const patch = async () => (await writePatch(test.repo, { last: commit, after: null })).content.toString();
    const before = [await notes(), await patch()];
    await test.git('config', 'format.notes', 'true');
    await test.git('config', 'notes.displayRef', 'refs/notes/*');
    await test.performOk(set(commit, 'SECRET note'));
    expect([await notes(), await patch()]).toEqual(before);
  });

  it('never lets a restore point name a ref outside branches, tags and notes', async () => {
    const test = await TestRepo.create();
    await test.performOk(set(await head(test), 'x'));
    const [point] = await test.service.points.list();
    const ref = `${RESTORE_REF_PREFIX}${point!.id}`;
    const raw = await test.git('cat-file', 'commit', ref);
    const forge = async (name: string) => {
      const forged = raw.replace('refs/notes/commits', name);
      const { stdout } = await test.runner.run(test.root, ['hash-object', '-t', 'commit', '-w', '--stdin'], { stdin: `${forged}\n` });
      await test.git('update-ref', ref, stdout.trim());
      return test.service.points.list();
    };
    expect(await forge('refs/notes/other')).toHaveLength(1);
    expect(await forge('refs/remotes/origin/main')).toEqual([]);
    expect(await forge('refs/notes/a b')).toEqual([]);
  });
});

describe('sharing notes', () => {
  /** Two copies of one remote, which has the first commit. */
  async function two() {
    const { local, remote } = await TestRepo.withRemote();
    const other = await TestRepo.clone(remote);
    return { local, other, remote, commit: await head(local) };
  }
  const push: OperationRequest = { type: 'pushNotes', remote: 'origin' };
  const get: OperationRequest = { type: 'getNotes', remote: 'origin' };
  const temporary = (test: TestRepo) => test.git('for-each-ref', 'refs/worktree/gitplex-notes');

  it('sends them, and gets them where there were none, as one undo', async () => {
    const { local, other, commit } = await two();
    await local.git('notes', 'add', '-m', 'from here', commit);
    await local.performOk(push);
    const planned = await other.plan(get);
    expect(planned.ok && planned.plan.steps.map((step) => step.command)).toEqual([
      'git fetch --no-tags --no-recurse-submodules origin +refs/notes/commits:refs/worktree/gitplex-notes/incoming',
      'git notes merge -s union refs/worktree/gitplex-notes/incoming',
      'git update-ref -d refs/worktree/gitplex-notes/incoming',
    ]);
    await there(other, get);
    expect(await noteOf(other, commit)).toBe('from here\n');
    expect(await temporary(other)).toBe('');
  });

  it('keeps both texts when both changed the same commit', async () => {
    const { local, other, commit } = await two();
    await local.git('notes', 'add', '-m', 'from here', commit);
    await local.performOk(push);
    await other.git('notes', 'add', '-m', 'from there', commit);
    await other.performOk(get);
    const note = await noteOf(other, commit);
    expect(note).toContain('from here');
    expect(note).toContain('from there');
    await other.performOk({ type: 'undo' });
    expect(await noteOf(other, commit)).toBe('from there\n');
  });

  it('says when there’s nothing new', async () => {
    const { local, commit } = await two();
    await local.git('notes', 'add', '-m', 'x', commit);
    await local.performOk(push);
    expect((await local.performOk(get)).message).toBe('You already have all those notes, so nothing is different.');
    expect(await temporary(local)).toBe('');
  });

  it('refuses to upload over notes it doesn’t have, and changes nothing', async () => {
    const { local, other, remote, commit } = await two();
    await local.git('notes', 'add', '-m', 'first', commit);
    await local.performOk(push);
    const there = await remote.git('rev-parse', 'refs/notes/commits');
    await other.git('notes', 'add', '-m', 'second', commit);
    const result = await other.perform(push);
    expect(result).toMatchObject({ status: 'failed', message: '“origin” has notes that you don’t have, so nothing was uploaded.' });
    expect(await remote.git('rev-parse', 'refs/notes/commits')).toBe(there);
  });

  it('says when the remote has no notes, and keeps yours', async () => {
    const { local, commit } = await two();
    await local.git('notes', 'add', '-m', 'mine', commit);
    const result = await local.perform(get);
    expect(result).toMatchObject({ status: 'failed', message: '“origin” has no notes yet, so there’s nothing to get.' });
    expect(await noteOf(local, commit)).toBe('mine\n');
    expect(await temporary(local)).toBe('');
  });

  it('refuses without notes, remotes or a known remote', async () => {
    const test = await TestRepo.create();
    expect(await problem(test, push)).toBe('This repository isn’t connected to a remote.');
    const { local } = await TestRepo.withRemote();
    expect(await problem(local, push)).toBe('There are no notes on this computer yet.');
    expect(await problem(local, { type: 'getNotes', remote: 'nowhere' })).toBe('There’s no remote named “nowhere”.');
  });
});
