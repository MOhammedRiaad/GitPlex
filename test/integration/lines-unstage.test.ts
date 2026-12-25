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

describe('unstaging lines', () => {
  it('takes only the chosen ones out of the next commit', async () => {
    const test = await edited('one\ntwo\n', 'ONE\ntwo\nthree\n');
    await test.git('add', '--all');
    await test.performOk(await linesRequest(test, 'unstageLines', 'a.txt', added('three')));
    expect(await stagedContent(test, 'a.txt')).toBe('ONE\ntwo\n');
    expect(await test.read('a.txt')).toBe('ONE\ntwo\nthree\n');
  });

  it('works on part of a new file, and makes it untracked with the last line', async () => {
    const test = await TestRepo.create();
    await test.write('new.txt', 'one\ntwo\n');
    await test.git('add', '--all');
    await test.performOk(await linesRequest(test, 'unstageLines', 'new.txt', added('one')));
    expect(await stagedContent(test, 'new.txt')).toBe('two\n');
    await test.performOk(await linesRequest(test, 'unstageLines', 'new.txt', everything));
    expect(await test.service.state()).toMatchObject({ staged: [], unstaged: [{ path: 'new.txt', kind: 'untracked' }] });
  });

  it('keeps a renamed file renamed', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n');
    const test = await edited(`${lines}\n`, `${lines}\n`);
    await test.git('mv', 'a.txt', 'b c.txt');
    await test.write('b c.txt', `${lines}\nextra\nmore\n`);
    await test.git('add', '--all');
    await test.performOk(await linesRequest(test, 'unstageLines', 'b c.txt', added('extra')));
    expect(await stagedContent(test, 'b c.txt')).toBe(`${lines}\nmore\n`);
    expect((await test.service.state()).staged).toMatchObject([{ kind: 'renamed', path: 'b c.txt', origPath: 'a.txt' }]);
  });

  it('brings back part of a file that’s staged as deleted', async () => {
    const test = await edited('one\ntwo\n', '');
    await test.git('rm', '--quiet', '--force', 'a.txt');
    await test.performOk(await linesRequest(test, 'unstageLines', 'a.txt', (line) => line.text === 'two'));
    expect(await stagedContent(test, 'a.txt')).toBe('two\n');
  });
});
