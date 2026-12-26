import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { searchFiles } from '../../src/core/git/searchFiles';
import { TestRepo } from '../helpers/testRepo';

const find = async (test: TestRepo, query: string, more: Partial<Parameters<typeof searchFiles>[1]> = {}) => {
  const { files, lines } = await searchFiles(test.repo, { version: 'HEAD', query, matchCase: false, pattern: false, ...more });
  return { lines, files: Object.fromEntries(files.map(({ path, matches }) => [path, matches.map(({ line }) => line)])) };
};

describe('searching the files of a version', () => {
  it('finds lines there, not on disk', async () => {
    const test = await TestRepo.create();
    await test.commitFile('src/ä b.txt', 'Hello\nworld\nsay hello: again\r\n');
    await test.git('tag', 'v1');
    await test.commitFile('src/ä b.txt', 'gone\n');
    await test.write('README.md', 'hello on disk only\nhello\n');
    expect(await find(test, 'hello', { version: 'refs/tags/v1' })).toEqual({ lines: 3, files: { 'README.md': [1], 'src/ä b.txt': [1, 3] } });
    expect(await find(test, 'hello')).toEqual({ lines: 1, files: { 'README.md': [1] } });
    expect(await find(test, 'Hello', { version: 'refs/tags/v1', matchCase: true })).toEqual({ lines: 1, files: { 'src/ä b.txt': [1] } });
    expect(await find(test, 'nothing like it')).toEqual({ lines: 0, files: {} });
    await expect(find(test, 'x', { version: 'refs/tags/none' })).rejects.toThrow('doesn’t exist anymore');
  });

  it('takes the text as it is, unless it’s a pattern', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', 'a.c\nabc\n-e x\n[\n');
    expect((await find(test, 'a.c')).files).toEqual({ a: [1] });
    expect((await find(test, 'a.c', { pattern: true })).files).toEqual({ a: [1, 2] });
    expect((await find(test, '-e x')).files).toEqual({ a: [3] });
    expect((await find(test, '[')).files).toEqual({ a: [4] });
    await expect(find(test, '[', { pattern: true })).rejects.toThrow('Git can’t read this pattern');
  });

  it('works with any settings and leaves pictures out', async () => {
    const test = await TestRepo.create();
    await test.commitFile('picture', Buffer.from('needle\0needle'));
    await test.commitFile('dir/a', 'x needle\n');
    for (const [name, value] of [['grep.column', 'true'], ['grep.lineNumber', 'false'], ['grep.patternType', 'perl'], ['color.grep', 'always'], ['color.ui', 'always'], ['submodule.recurse', 'true']] as const) await test.git('config', name, value);
    const { files } = await searchFiles(test.repo, { version: 'HEAD', query: 'needle', matchCase: true, pattern: false });
    expect(files).toEqual([{ path: 'dir/a', matches: [{ line: 1, text: 'x needle', start: 2, end: 8 }] }]);
  });

  it('stops after enough lines, and when someone cancels', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a', 'needle\n'.repeat(1200));
    const found = await searchFiles(test.repo, { version: 'HEAD', query: 'needle', matchCase: true, pattern: false });
    expect([found.lines, found.more, found.files[0]!.matches.length]).toEqual([1200, true, 1000]);
    await expect(searchFiles(test.repo, { version: 'HEAD', query: 'needle', matchCase: true, pattern: false }, AbortSignal.abort())).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('finds the same as a plain search, in random files', async () => {
    const test = await TestRepo.create();
    const line = fc.array(fc.constantFrom('a', 'B', 'b', '.', '*', '\\', '[', '-', ' ', 'é', '$'), { maxLength: 6 }).map((parts) => parts.join(''));
    const query = line.filter((text) => text !== '');
    await fc.assert(
      fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 12 }), query, async (lines, text) => {
        await test.write('random', `${lines.join('\n')}\n`);
        await test.git('add', 'random');
        await test.git('commit', '--quiet', '--allow-empty', '-m', 'Random');
        const expected = lines.flatMap((content, index) => (content.includes(text) ? [index + 1] : []));
        expect((await find(test, text, { matchCase: true })).files['random'] ?? []).toEqual(expected);
      }),
      { numRuns: 25 },
    );
  });
});
