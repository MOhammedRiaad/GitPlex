import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PatchSource } from '../../src/shared/types';
import { gitSupports } from '../helpers/gitVersion';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

async function save(test: TestRepo, source: PatchSource, change: (content: Buffer) => Buffer = (content) => content) {
  const { name, content } = await test.service.patch(source);
  const file = join(await temporaryFolder(), `sent [1] ${name}`);
  await writeFile(file, change(content));
  return file;
}
const apply = async (test: TestRepo, file: string, as?: 'commits' | 'changes') => {
  const request = await test.service.patchRequest(file);
  if (request.type !== 'applyPatch') throw new Error('Unexpected');
  return { ...request, ...(as ? { as } : {}) };
};
const log = (test: TestRepo) => test.git('log', '--format=%an|%ae|%at|%B');

/** Two copies of a project, one with more commits. */
async function pair() {
  const mine = await TestRepo.create();
  const theirs = await TestRepo.clone(mine);
  return { mine, theirs, base: await mine.git('rev-parse', 'HEAD') };
}

describe('sending commits as a patch', () => {
  it('gives someone else the same commits', async () => {
    const { mine, theirs, base } = await pair();
    await mine.git('config', 'user.name', 'Zoë Ångström');
    await mine.commitFile('a.txt', 'a\n', '[api] Add a file with a very long subject, so that the mail header has to be folded into more lines ✨');
    await mine.commitFile('crlf.txt', 'one\r\ntwo\r\n', 'Windows line breaks\n\nWith a body.\n\n- and a list');
    await mine.write('image.bin', Buffer.from([0, 1, 2, 255, 0]));
    await mine.git('add', '--all');
    await mine.git('commit', '--quiet', '-m', 'Binary');
    await mine.git('mv', 'a.txt', 'ä ö.txt');
    await mine.commitFile('crlf.txt', 'one\r\n2\r\n', 'Rename and change');
    const last = await mine.git('rev-parse', 'HEAD');
    // None of these settings may change the file.
    for (const [name, value] of [['diff.noprefix', 'true'], ['format.attach', 'x'], ['format.signOff', 'true'], ['format.coverLetter', 'true'], ['color.ui', 'always'], ['format.subjectPrefix', 'X'], ['format.headers', 'Cc: a@example.com']]) await mine.git('config', name!, value!);
    const file = await save(mine, { last, after: base });
    const request = await apply(theirs, file);
    expect(request.as).toBe('commits');
    expect(await theirs.plan(request)).toMatchObject({
      plan: { risk: 'safe', warnings: [], summary: expect.stringContaining('Adds 4 commits'), files: { paths: expect.arrayContaining(['image.bin', 'crlf.txt', 'ä ö.txt']) } },
    });
    expect(await theirs.plan(request)).toMatchObject({ plan: { summary: expect.stringContaining('“[api] Add a file') } });
    expect(await theirs.plan({ ...request, as: 'changes' })).toMatchObject({ ok: false, problem: expect.stringContaining('build on each other') });
    const before = await theirs.fingerprint();
    await theirs.performOk(request);
    expect(await log(theirs)).toBe(await log(mine));
    expect(await theirs.git('rev-parse', 'HEAD^{tree}')).toBe(await mine.git('rev-parse', 'HEAD^{tree}'));
    await theirs.performOk({ type: 'undo' });
    expect(await theirs.fingerprint()).toBe(before);
  });

  it('works for one commit, the first one, and as changes', async () => {
    const { mine, theirs, base } = await pair();
    const one = await mine.commitFile('a.txt', 'a\n', 'Fix: the “thing”/v2!');
    expect((await mine.service.patch({ last: one, after: null })).name).toBe('fix-the-thing-v2.patch');
    const file = await save(mine, { last: one, after: null });
    await theirs.performOk(await apply(theirs, file, 'changes'));
    expect(await theirs.git('status', '--porcelain')).toBe('A  a.txt');
    expect((await mine.service.patch({ last: base, after: null })).content.toString()).toContain('Subject: [PATCH] Initial commit');
  });

  it('says when there’s nothing to save, or a merge', async () => {
    const { mine, base } = await pair();
    await expect(mine.service.patch({ staged: true })).rejects.toThrow('Nothing is staged');
    await expect(mine.service.patch({ last: '0'.repeat(40), after: null })).rejects.toThrow();
    await mine.git('commit', '--quiet', '--allow-empty', '-m', 'Empty');
    await mine.git('switch', '--quiet', '-c', 'side', base);
    await mine.commitFile('b.txt', 'b\n');
    await mine.git('merge', '--quiet', '-m', 'Merge', 'main');
    const merge = await mine.git('rev-parse', 'HEAD');
    await expect(mine.service.patch({ last: merge, after: null })).rejects.toThrow('This commit is a merge');
    await expect(mine.service.patch({ last: merge, after: base })).rejects.toThrow('merge among these commits');
  });
});

describe('sending staged changes', () => {
  it('leaves out what isn’t staged', async () => {
    const { mine, theirs } = await pair();
    await mine.write('README.md', 'staged\n');
    await mine.write('new.bin', Buffer.from([0, 200, 0]));
    await mine.git('add', '--all');
    await mine.write('README.md', 'later\n');
    const request = await apply(theirs, await save(mine, { staged: true }));
    expect(request.as).toBe('changes');
    expect(await theirs.plan({ ...request, as: 'commits' })).toMatchObject({ ok: false, problem: expect.stringContaining('no commits') });
    await theirs.performOk(request);
    expect(await theirs.git('write-tree')).toBe(await mine.git('write-tree'));
    expect(await theirs.read('README.md')).toBe('staged\n');
  });
});

describe('applying a patch that doesn’t fit', () => {
  async function clash() {
    const { mine, theirs, base } = await pair();
    await mine.commitFile('ok.txt', 'fine\n', 'Fits');
    await mine.commitFile('README.md', 'mine\n', 'Clashes');
    // The version the patch was made for is in both repositories, so Git can compare.
    await theirs.commitFile('README.md', 'theirs\n', 'Other');
    return { theirs, file: await save(mine, { last: await mine.git('rev-parse', 'HEAD'), after: base }) };
  }

  it('changes nothing as commits, and keeps uncommitted work', async () => {
    const { theirs, file } = await clash();
    await theirs.commitFile('edited.txt', '1\n');
    await theirs.write('edited.txt', '2\n');
    await theirs.write('new.txt', 'new\n');
    const before = await theirs.fingerprint();
    const request = await apply(theirs, file);
    expect(await theirs.plan(request)).toMatchObject({ plan: { risk: 'caution', warnings: [expect.stringContaining('nothing changes')] } });
    expect(await theirs.perform(request)).toMatchObject({ status: 'failed', message: expect.stringContaining('doesn’t fit'), suggestion: expect.stringContaining('as changes') });
    expect(await theirs.fingerprint()).toBe(before);
    expect(await theirs.repo.applying()).toBe(false);
    expect((await theirs.service.state()).undo).toBeNull();
  });

  it('leaves conflicts to settle as changes, and undo goes back', async () => {
    const { theirs, file } = await clash();
    const before = await theirs.fingerprint();
    const request = await apply(theirs, file, 'changes');
    expect(await theirs.perform(request)).toMatchObject({ status: 'conflicts', files: ['README.md'] });
    expect(await theirs.read('ok.txt')).toBe('fine\n');
    const conflict = await theirs.service.conflict('README.md');
    expect(conflict).toMatchObject({ status: 'places' });
    await theirs.performOk({ type: 'undo' });
    expect(await theirs.fingerprint()).toBe(before);
  });

  it('never replaces files or edits of your own', async () => {
    const { mine, theirs, base } = await pair();
    await mine.commitFile('new.txt', 'mine\n', 'New');
    await mine.commitFile('README.md', 'mine\n', 'Edit');
    const last = await mine.git('rev-parse', 'HEAD');
    const file = await save(mine, { last, after: base });
    await theirs.write('.git/info/exclude', 'new.txt\n');
    await theirs.write('new.txt', 'ignored\n');
    const before = await theirs.fingerprint();
    expect(await theirs.perform(await apply(theirs, file, 'changes'))).toMatchObject({ status: 'failed' });
    expect(await theirs.fingerprint()).toBe(before);
    const request = await apply(theirs, file, 'commits');
    expect(await theirs.plan(request)).toMatchObject({ plan: { warnings: [expect.stringContaining('This replaces new.txt')] } });
    // Git replaces ignored files here since 2.34, and doesn’t ask.
    expect(await theirs.perform(request)).toMatchObject({ status: gitSupports(2, 34) ? 'done' : 'failed' });
    if (gitSupports(2, 34)) await theirs.performOk({ type: 'undo' });
    expect(await theirs.fingerprint()).toBe(before);
    await theirs.remove('new.txt');
    await theirs.write('README.md', 'edited\n');
    expect(await theirs.plan(await apply(theirs, file, 'changes'))).toMatchObject({ ok: false, problem: expect.stringContaining('README.md, which you edited too') });
    expect(await theirs.perform(await apply(theirs, file, 'commits'))).toMatchObject({ status: 'failed' });
    expect(await theirs.read('README.md')).toBe('edited\n');
    expect(await theirs.git('log', '--format=%s')).toBe('Initial commit');
    await theirs.git('add', '--all');
    expect(await theirs.plan(await apply(theirs, file, 'commits'))).toMatchObject({ ok: false, problem: 'You have staged changes.' });
  });

  it('says when the changes are there already', async () => {
    const { mine, theirs, base } = await pair();
    const last = await mine.commitFile('README.md', 'same\n', 'Same');
    const file = await save(mine, { last, after: base });
    await theirs.performOk(await apply(theirs, file));
    expect(await theirs.perform(await apply(theirs, file))).toMatchObject({ status: 'done', message: expect.stringContaining('already have') });
    expect(await theirs.git('log', '--format=%s')).toBe('Same\nInitial commit');
  });
});

describe('picking a patch', () => {
  it('refuses other files, and files nobody picked', async () => {
    const { mine, theirs, base } = await pair();
    const file = join(await temporaryFolder(), 'notes.patch');
    await writeFile(file, 'just text\n');
    expect(await theirs.plan(await apply(theirs, file))).toMatchObject({ ok: false, problem: '“notes.patch” isn’t a patch that Git can read.' });
    expect(await theirs.plan(await apply(theirs, `${file}.gone`))).toMatchObject({ ok: false, problem: 'That file doesn’t exist anymore.' });
    const last = await mine.commitFile('a.txt', 'a\n');
    const other = await save(mine, { last, after: base });
    expect(await theirs.plan({ type: 'applyPatch', file: other, as: 'commits' })).toMatchObject({ ok: false });
  });

  it('shows the plan again when the file changed in the meantime', async () => {
    const { mine, theirs, base } = await pair();
    const last = await mine.commitFile('a.txt', 'a\n');
    const file = await save(mine, { last, after: base });
    const request = await apply(theirs, file);
    const planned = await theirs.plan(request);
    if (!planned.ok) throw new Error(planned.problem);
    await writeFile(file, (await mine.service.patch({ last, after: base })).content.toString().replace('+a\n', '+b\n'));
    expect(await theirs.service.execute(request, planned.plan.fingerprint)).toMatchObject({ status: 'changed' });
    expect(await theirs.read('a.txt')).toBeNull();
  });

  it('takes patches that went through a program with Windows line breaks', async () => {
    const { mine, theirs, base } = await pair();
    const last = await mine.commitFile('README.md', 'hello\nmore\n', 'More');
    const file = await save(mine, { last, after: base }, (content) => Buffer.from(content.toString().replaceAll('\n', '\r\n')));
    await theirs.performOk(await apply(theirs, file));
    expect(await theirs.read('README.md')).toBe('hello\nmore\n');
  });

  it('leaves a patch alone that someone applies in a terminal', async () => {
    const { mine, theirs, base } = await pair();
    const last = await mine.commitFile('README.md', 'mine\n', 'Mine');
    await theirs.commitFile('README.md', 'theirs\n');
    const file = await save(mine, { last, after: base });
    await theirs.git('am', file).catch(() => undefined);
    expect(await theirs.repo.applying()).toBe(true);
    expect(await theirs.plan(await apply(theirs, file))).toMatchObject({ ok: false, problem: expect.stringContaining('Another patch') });
    expect(await theirs.repo.applying()).toBe(true);
  });
});
