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

describe('staging lines', () => {
  it('stages only the chosen ones and leaves the file alone', async () => {
    const test = await edited('one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n');
    const request = await linesRequest(test, 'stageLines', 'a.txt', added('four'));
    expect(await test.performOk(request)).toMatchObject({ message: 'Staged 1 line in a.txt.', undoable: false });
    expect(await stagedContent(test, 'a.txt')).toBe('one\ntwo\nthree\nfour\n');
    expect(await test.read('a.txt')).toBe('one\nTWO\nthree\nfour\n');
    // The rest is still there to stage.
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', everything));
    expect(await stagedContent(test, 'a.txt')).toBe('one\nTWO\nthree\nfour\n');
    expect((await test.service.state()).unstaged).toEqual([]);
  });

  it('stages part of a new file', async () => {
    const test = await TestRepo.create();
    await test.write('new ü.txt', 'keep\nwait\n');
    await test.performOk(await linesRequest(test, 'stageLines', 'new ü.txt', added('keep')));
    expect(await stagedContent(test, 'new ü.txt')).toBe('keep\n');
    expect(await test.service.state()).toMatchObject({ staged: [{ kind: 'added' }], unstaged: [{ kind: 'modified' }] });
  });

  it('stages part of a deleted file', async () => {
    const test = await edited('one\ntwo\n', '');
    await test.remove('a.txt');
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', (line) => line.text === 'one'));
    expect(await stagedContent(test, 'a.txt')).toBe('two\n');
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', everything));
    expect(await stagedContent(test, 'a.txt')).toBeNull();
  });

  it('works before the first commit', async () => {
    const test = await TestRepo.create({ commit: false });
    await test.write('a.txt', 'one\ntwo\n');
    await test.performOk(await linesRequest(test, 'stageLines', 'a.txt', added('one')));
    expect(await stagedContent(test, 'a.txt')).toBe('one\n');
    await test.performOk(await linesRequest(test, 'unstageLines', 'a.txt', everything));
    expect((await test.service.state()).staged).toEqual([]);
  });
});
