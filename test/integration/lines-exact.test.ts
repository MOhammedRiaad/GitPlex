import { describe, expect, it } from 'vitest';
import { linesRequest, stagedContent } from '../helpers/lines';
import { TestRepo } from '../helpers/testRepo';

const added = (text: string) => (line: { kind: string; text: string }) => line.kind === 'added' && line.text === text;
const everything = () => true;

async function edited(before: string, after: string, path = 'a.txt') {
  const test = await TestRepo.create();
  await test.commitFile(path, before);
  await test.write(path, after);
  return test;
}

describe('staging lines exactly', () => {
  it.each([
    ['a space', 'my file.txt'],
    ['a pattern', '[a]*.txt'.replace('*', '+')],
    ['quotes and accents', "dir/it's ü.txt"],
    ['a leading dash', '-dash.txt'],
    ['a name like a diff prefix', 'a/b/c.txt'],
  ])('handles a name with %s', async (_, path) => {
    const test = await edited('one\n', 'one\ntwo\nthree\n', path);
    await test.performOk(await linesRequest(test, 'stageLines', path, added('two')));
    expect(await stagedContent(test, path)).toBe('one\ntwo\n');
  });

  it('keeps bytes that aren’t UTF-8', async () => {
    const test = await TestRepo.create();
    await test.commitFile('latin.txt', 'x\n');
    await test.write('latin.txt', Buffer.from('x\ncaf\xe9\nna\xefve\n', 'latin1'));
    await test.performOk(await linesRequest(test, 'stageLines', 'latin.txt', (line) => line.text.startsWith('caf')));
    expect(await stagedContent(test, 'latin.txt')).toBe('x\ncaf\xe9\n');
  });

  it('keeps Windows line endings as they are', async () => {
    const test = await edited('one\r\ntwo\r\n', 'one\r\nTWO\r\nthree\r\n');
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', added('three\r')));
    expect(await stagedContent(test, 'a.txt')).toBe('one\r\ntwo\r\nthree\r\n');
  });

  it('stores line endings the way Git is set to', async () => {
    const test = await TestRepo.create();
    await test.git('config', 'core.autocrlf', 'true');
    await test.commitFile('a.txt', 'one\r\ntwo\r\n');
    await test.write('a.txt', 'one\r\ntwo\r\nthree\r\nfour\r\n');
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', added('three')));
    expect(await stagedContent(test, 'a.txt')).toBe('one\ntwo\nthree\n');
    // Discarding writes to the file, which keeps its Windows line endings.
    await test.performOk(await linesRequest(test, 'discardLines', 'a.txt', added('four')));
    expect(await test.read('a.txt')).toBe('one\r\ntwo\r\nthree\r\n');
  });

  it('adds a missing line break only when it has to', async () => {
    const test = await edited('one', 'one\ntwo\nthree');
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', added('two')));
    expect(await stagedContent(test, 'a.txt')).toBe('one\ntwo\n');
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', everything));
    expect(await stagedContent(test, 'a.txt')).toBe('one\ntwo\nthree');
  });

  it('isn’t affected by the user’s settings for diffs and patches', async () => {
    const test = await edited('one\n\nend\n', 'one\n\ntwo  \nend\n');
    for (const [key, value] of [
      ['diff.noprefix', 'true'],
      ['diff.mnemonicPrefix', 'true'],
      ['diff.suppressBlankEmpty', 'true'],
      ['diff.external', 'false'],
      ['color.ui', 'always'],
      ['apply.whitespace', 'fix'],
      ['core.quotePath', 'false'],
    ] as const) {
      await test.git('config', key, value);
    }
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', everything));
    expect(await stagedContent(test, 'a.txt')).toBe('one\n\ntwo  \nend\n');
  });
});
