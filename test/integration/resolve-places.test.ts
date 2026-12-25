import { describe, expect, it } from 'vitest';
import type { OperationRequest, PlaceChoice } from '../../src/shared/types';
import { CONFLICTED as FILE, conflicted } from '../helpers/conflict';
import { TestRepo } from '../helpers/testRepo';

async function places(test: TestRepo) {
  const file = await test.service.conflict(FILE);
  if (file.status !== 'places') throw new Error(`Expected places, got ${JSON.stringify(file)}`);
  return file;
}
async function choose(test: TestRepo, choices: (PlaceChoice | null)[]): Promise<OperationRequest> {
  return { type: 'resolvePlaces', path: FILE, conflict: (await places(test)).id, choices };
}
const BASE = '1\n2\n3\n4\n5\n6\n7\n8\n9\n';
const two = () => conflicted(BASE, BASE.replace('2', 'mine').replace('8', 'my end'), BASE.replace('2', 'yours').replace('8', 'your end'));

describe('settling conflicts place by place', () => {
  it('uses another side in each place, and marks the file as resolved', async () => {
    const test = await two();
    expect((await places(test)).places).toEqual([
      { line: 2, before: ['1'], ours: ['mine'], base: null, theirs: ['yours'], after: ['3', '4', '5'] },
      { line: 12, before: ['6', '7'], ours: ['my end'], base: null, theirs: ['your end'], after: ['9'] },
    ]);
    const request = await choose(test, ['theirs', 'ours-theirs']);
    expect(await test.plan(request)).toMatchObject({ plan: { risk: 'safe', steps: [{ args: ['add', '--', FILE] }] } });
    expect(await test.performOk(request)).toMatchObject({ message: `Resolved ${FILE}.`, undoable: false });
    expect(await test.read(FILE)).toBe('1\nyours\n3\n4\n5\n6\n7\nmy end\nyour end\n9\n');
    expect((await test.service.state()).conflicted).toEqual([]);
    expect(await test.service.conflict(FILE)).toEqual({ status: 'none' });
    await test.performOk({ type: 'continue' });
    expect(await test.git('show', `HEAD:${FILE}`)).toBe('1\nyours\n3\n4\n5\n6\n7\nmy end\nyour end\n9');
  });

  it('saves some choices and leaves the rest for later', async () => {
    const test = await two();
    const first = await choose(test, [null, 'theirs']);
    expect(await test.performOk(first)).toMatchObject({ message: `Saved your choices. 1 place is left in ${FILE}.` });
    expect((await test.service.state()).conflicted).toHaveLength(1);
    expect((await places(test)).places).toMatchObject([{ ours: ['mine'], theirs: ['yours'] }]);
    // The same request again is about content that isn’t there anymore.
    expect(await test.plan(first)).toMatchObject({ ok: false, problem: expect.stringContaining('changed since you chose') });
    await test.performOk(await choose(test, ['ours']));
    expect(await test.read(FILE)).toBe(BASE.replace('2', 'mine').replace('8', 'your end'));
  });

  it('keeps what someone already did by hand, and Recover has the version before', async () => {
    const test = await two();
    const marked = (await test.read(FILE))!;
    await test.write(FILE, marked.replace(/<{7}[^]*?>{7} other\n/, 'by hand\n').replace('9\n', '9\nextra\n'));
    const edited = await test.read(FILE);
    await test.performOk(await choose(test, ['ours']));
    expect(await test.read(FILE)).toBe('1\nby hand\n3\n4\n5\n6\n7\nmy end\n9\nextra\n');
    await test.performOk({ type: 'abort' });
    const entry = (await test.service.recovery()).entries.find(({ label }) => label === `Resolve ${FILE}`)!;
    await test.performOk({ type: 'restoreFiles', entry: entry.id, paths: [FILE] });
    expect(await test.read(FILE)).toBe(edited);
  });

  it('shows the version before both changes when Git writes it', async () => {
    const test = await TestRepo.create();
    await test.git('config', 'merge.conflictStyle', 'diff3');
    await conflicted('base\n', 'mine\n', 'yours\n', test);
    expect((await places(test)).places).toMatchObject([{ ours: ['mine'], base: ['base'], theirs: ['yours'] }]);
    await test.performOk(await choose(test, ['theirs']));
    expect(await test.read(FILE)).toBe('yours\n');
  });

  it('follows .gitattributes for longer marks', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitattributes', '*.txt conflict-marker-size=12\n');
    await conflicted('Title\n', 'Mine\n=======\n', 'Yours\n=======\n', test);
    expect((await places(test)).places).toMatchObject([{ ours: ['Mine'], theirs: ['Yours'] }]);
    await test.performOk(await choose(test, ['ours']));
    expect(await test.read(FILE)).toBe('Mine\n=======\n');
  });

  it('keeps bytes that aren’t UTF-8, and Windows line endings', async () => {
    const test = await TestRepo.create();
    const latin = (text: string) => Buffer.from(text, 'latin1');
    const bytes = (path: string) => test.repo.blob('HEAD', path);
    await test.write(FILE, latin('é\r\nx\r\n'));
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Base');
    await test.git('switch', '--quiet', '-c', 'other');
    await test.write(FILE, latin('é\r\nà\r\n'));
    await test.git('commit', '--quiet', '--all', '-m', 'Theirs');
    await test.git('switch', '--quiet', 'main');
    await test.write(FILE, latin('é\r\nû\r\n'));
    await test.git('commit', '--quiet', '--all', '-m', 'Ours');
    await test.perform({ type: 'merge', source: 'other', strategy: 'auto' });
    await test.performOk(await choose(test, ['ours-theirs']));
    await test.performOk({ type: 'continue' });
    expect(await bytes(FILE)).toEqual(latin('é\r\nû\r\nà\r\n'));
  });

  it('settles what a stash and a rebase leave behind', async () => {
    const test = await TestRepo.create();
    await test.commitFile(FILE, 'base\n');
    await test.write(FILE, 'stashed\n');
    await test.performOk({ type: 'stash', message: '', untracked: true });
    await test.commitFile(FILE, 'newer\n', 'Newer');
    const stash = (await test.service.state()).stashes[0]!.oid;
    expect(await test.perform({ type: 'applyStash', stash, keep: false })).toMatchObject({ status: 'conflicts' });
    expect(await test.plan(await choose(test, ['theirs']))).toMatchObject({ plan: { undo: { note: expect.stringMatching(/\? Bring the file back/) } } });
    await test.performOk(await choose(test, ['theirs']));
    expect(await test.read(FILE)).toBe('stashed\n');

    await test.git('reset', '--quiet', '--hard');
    await test.git('switch', '--quiet', '-c', 'topic', 'HEAD~1');
    await test.commitFile(FILE, 'topic\n', 'Topic');
    expect(await test.perform({ type: 'merge', source: 'main', strategy: 'rebase' })).toMatchObject({ status: 'conflicts' });
    await test.performOk(await choose(test, ['theirs']));
    await test.performOk({ type: 'continue' });
    expect(await test.read(FILE)).toBe('topic\n');
  });

  it('says why a file has no places to choose', async () => {
    const test = await two();
    expect(await test.service.conflict('README.md')).toEqual({ status: 'none' });
    const request = await choose(test, ['ours', 'ours']);
    expect(await test.plan({ ...request, choices: [null, null] } as OperationRequest)).toMatchObject({ problem: expect.stringContaining('at least one place') });
    expect(await test.plan({ ...request, choices: ['ours'] } as OperationRequest)).toMatchObject({ problem: expect.stringContaining('changed since') });
    await test.write(FILE, 'all done\n');
    expect(await test.service.conflict(FILE)).toEqual({ status: 'unmarked' });
    expect(await test.plan(request)).toMatchObject({ ok: false });
    await test.write(FILE, '<<<<<<< HEAD\n');
    expect(await test.service.conflict(FILE)).toMatchObject({ status: 'unsupported', reason: expect.stringContaining('incomplete') });
    expect(await test.plan(request)).toMatchObject({ problem: expect.stringContaining('incomplete') });
    await test.write(FILE, `<<<<<<< a\n${'x\n'.repeat(5001)}=======\n>>>>>>> b\n`);
    expect(await test.service.conflict(FILE)).toMatchObject({ reason: expect.stringContaining('too much') });
    await test.write(FILE, 'x'.repeat(5 * 1024 * 1024 + 1));
    expect(await test.service.conflict(FILE)).toMatchObject({ reason: expect.stringContaining('too large') });
    await test.write(FILE, 'a\0b');
    expect(await test.service.conflict(FILE)).toMatchObject({ reason: expect.stringContaining('isn’t text') });
    await test.remove(FILE);
    expect(await test.service.conflict(FILE)).toMatchObject({ reason: expect.stringContaining('isn’t a normal file') });
    await test.performOk({ type: 'resolve', paths: [FILE], side: 'ours' });
    expect(await test.plan(request)).toMatchObject({ problem: 'This file has no conflicts anymore.' });
  });

  it('has nothing to choose when only one side has the file', async () => {
    const test = await TestRepo.create();
    await test.commitFile(FILE, 'base\n');
    await test.git('switch', '--quiet', '-c', 'other');
    await test.commitFile(FILE, 'theirs\n');
    await test.git('switch', '--quiet', 'main');
    await test.git('rm', '--quiet', '--', `:(literal)${FILE}`);
    await test.git('commit', '--quiet', '-m', 'Gone');
    await test.perform({ type: 'merge', source: 'other', strategy: 'auto' });
    expect(await test.service.conflict(FILE)).toMatchObject({ status: 'unsupported', reason: expect.stringContaining('Only one side') });
  });
});
