import { describe, expect, it } from 'vitest';
import type { ChosenLines } from '../../src/shared/types';
import { committedContent as content, commitAll as save, linesOfCommit as pick, splitLines as split } from '../helpers/splitLines';
import { TestRepo } from '../helpers/testRepo';

const head = (test: TestRepo) => test.git('rev-parse', 'HEAD');
const tree = (test: TestRepo) => test.git('rev-parse', 'HEAD^{tree}');

describe('splitting a commit by lines', () => {
  it('separates the lines of one file, with a newer commit on top', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'one\ntwo\nthree\n');
    await test.write('a.txt', 'ONE\ntwo\nthree\nfour\n');
    const both = await save(test, 'Both');
    await test.commitFile('a.txt', 'ONE\ntwo\nthree\nfour\nfive\n');
    const [before, files] = [await test.fingerprint(), await tree(test)];

    const lines = await pick(test, both, 'a.txt', ({ text }) => text === 'four');
    const planned = await test.plan(split(both, ['a.txt'], [lines]));
    expect(planned.ok && planned.plan).toMatchObject({ patchHeading: 'Lines for the second commit' });
    await test.performOk(split(both, ['a.txt'], [lines]));
    expect(await test.git('log', '-3', '--format=%s')).toContain('Second half\nFirst half');
    expect(await content(test, 'HEAD~2:a.txt')).toBe('one\ntwo\nthree\nfour\n');
    expect(await content(test, 'HEAD~1:a.txt')).toBe('ONE\ntwo\nthree\nfour\n');
    expect(await tree(test)).toBe(files);
    expect(await test.git('status', '--porcelain')).toBe('');

    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('mixes whole files, lines and files for later', async () => {
    const test = await TestRepo.create();
    await test.commitFile('gone.txt', 'x\ny\n');
    await test.remove('gone.txt');
    await test.write('[new].txt', 'a\nb\n');
    await test.write('whole.txt', 'w\n');
    await test.write('later.txt', 'l\n');
    const mix = await save(test, 'Mix');
    const files = await tree(test);
    const lines = [
      await pick(test, mix, '[new].txt', ({ text }) => text === 'b'),
      await pick(test, mix, 'gone.txt', ({ text }) => text === 'x'),
    ];
    await test.performOk(split(mix, ['[new].txt', 'gone.txt', 'whole.txt'], lines));
    expect((await test.git('ls-tree', '--name-only', 'HEAD~1')).split('\n').sort()).toEqual(
      ['README.md', '[new].txt', 'gone.txt', 'whole.txt'].sort(),
    );
    expect(await content(test, 'HEAD~1:[new].txt')).toBe('b\n');
    expect(await content(test, 'HEAD~1:gone.txt')).toBe('y\n');
    expect(await tree(test)).toBe(files);
    expect(await test.read('gone.txt')).toBeNull();
  });

  it('works for the first commit of a repository', async () => {
    const test = await TestRepo.create({ commit: false });
    await test.write('a.txt', 'one\ntwo\n');
    const first = await save(test, 'Start');
    await test.performOk(split(first, ['a.txt'], [await pick(test, first, 'a.txt', ({ text }) => text === 'two')]));
    expect(await test.git('rev-list', '--count', 'HEAD')).toBe('2');
    expect(await content(test, 'HEAD~1:a.txt')).toBe('two\n');
    expect(await content(test, 'HEAD:a.txt')).toBe('one\ntwo\n');
  });

  it('puts a new name in the first commit, with the chosen lines', async () => {
    const test = await TestRepo.create();
    const text = Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n');
    await test.commitFile('old name.txt', `${text}\n`);
    await test.git('mv', 'old name.txt', 'new name.txt');
    await test.write('new name.txt', `top\n${text}\nbottom\n`);
    const renamed = await save(test, 'Rename');
    const files = await tree(test);
    await test.performOk(
      split(renamed, ['new name.txt'], [await pick(test, renamed, 'new name.txt', (line) => line.text === 'top')]),
    );
    expect(await content(test, 'HEAD~1:new name.txt')).toBe(`top\n${text}\n`);
    expect(await test.git('ls-tree', '--name-only', 'HEAD~1', 'old name.txt')).toBe('');
    expect(await tree(test)).toBe(files);
  });

  it('works for files that aren’t on disk because of the chosen folders', async () => {
    const test = await TestRepo.create();
    await test.write('dir/a.txt', 'one\ntwo\n');
    const added = await save(test, 'Add');
    await test.git('sparse-checkout', 'init', '--cone');
    await test.git('sparse-checkout', 'set', 'nothing');
    const files = await tree(test);
    await test.performOk(split(added, ['dir/a.txt'], [await pick(test, added, 'dir/a.txt', ({ text }) => text === 'one')]));
    expect(await tree(test)).toBe(files);
    expect(await test.git('status', '--porcelain')).toBe('');
    expect(await test.read('dir/a.txt')).toBeNull();
  });

  it('goes back when one of the commits would be empty', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'one');
    await test.write('a.txt', 'one\ntwo\n');
    const both = await save(test, 'Both');
    const before = await test.fingerprint();
    // Adding a line after “one” needs its line break too, so that’s already everything.
    const lines = await pick(test, both, 'a.txt', ({ text }) => text === 'two');
    expect(await test.perform(split(both, ['a.txt'], [lines]))).toMatchObject({
      status: 'failed',
      message: 'One of the two commits would be empty, so nothing changed.',
    });
    expect(await test.fingerprint()).toBe(before);
    expect(await test.service.state()).toMatchObject({ inProgress: null });
  });

  it('refuses lines that it can’t separate', async () => {
    const test = await TestRepo.create();
    await test.write('a.txt', 'one\ntwo\n');
    await test.write('image.bin', '\0\x01');
    const both = await save(test, 'Both');
    const refusal = async (paths: string[], lines: ChosenLines[] = []) => {
      const planned = await test.plan(split(both, paths, lines));
      return planned.ok ? null : planned.problem;
    };
    const some = await pick(test, both, 'a.txt', ({ text }) => text === 'one');
    const every = await pick(test, both, 'a.txt', () => true);
    expect(await refusal(['image.bin'], [some])).toBe('Some of these lines aren’t in the first commit.');
    expect(await refusal(['a.txt'], [{ ...some, diff: '0'.repeat(16) }])).toContain('look different now');
    expect(await refusal(['a.txt'], [{ ...some, lines: [999] }])).toBe('Choose at least one line of “a.txt”.');
    expect(await refusal(['image.bin'], [{ ...some, path: 'image.bin' }])).toContain('isn’t text');
    expect(await refusal(['a.txt', 'image.bin'], [every])).toBe('Leave at least one file or line for the second commit.');
    // All lines are the same as the whole file.
    expect(await refusal(['a.txt'], [every])).toBeNull();

    expect(await test.service.commitDiff(both, 'nope.txt')).toEqual({ status: 'none' });
    expect(await test.service.commitDiff(both, 'image.bin')).toMatchObject({ status: 'unsupported' });
  });

  it('refuses to keep part of a deleted file where something else has its name', async () => {
    const test = await TestRepo.create();
    await test.commitFile('thing/inside.txt', 'x\ny\n');
    // Removes the empty folder too.
    await test.git('rm', '--quiet', 'thing/inside.txt');
    await test.write('thing', 'z\n');
    const replaced = await save(test, 'Replace');
    const lines = await pick(test, replaced, 'thing/inside.txt', ({ text }) => text === 'x');
    expect(await test.plan(split(replaced, ['thing', 'thing/inside.txt'], [lines]))).toMatchObject({
      ok: false,
      suggestion: 'Keep them in the same commit.',
    });

    // The other way around, Git shows both as one change.
    await test.remove('thing');
    await test.write('thing/inside.txt', 'different\n');
    expect(await test.service.commitDiff(await save(test, 'Back'), 'thing')).toMatchObject({
      status: 'unsupported',
      reason: expect.stringContaining('folder replaced it'),
    });
  });

  it('shows the same lines whatever the user’s settings are', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'one\n\ntwo\n');
    const commit = await test.commitFile('a.txt', 'one\n\nthree\n').then(() => head(test));
    const usual = await test.service.commitDiff(commit, 'a.txt');
    for (const [name, value] of [['diff.noprefix', 'true'], ['diff.context', '0'], ['color.ui', 'always'], ['diff.suppressBlankEmpty', 'true']]) {
      await test.git('config', name!, value!);
    }
    expect(await test.service.commitDiff(commit, 'a.txt')).toEqual(usual);
  });
});
