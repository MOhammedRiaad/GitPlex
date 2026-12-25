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

describe('discarding lines', () => {
  it('always asks, shows the lines, and undo brings them back', async () => {
    const test = await edited('one\ntwo\n', 'one\nTWO\nthree\n');
    const request = await linesRequest(test, 'discardLines', 'a.txt', added('three'));
    const before = await test.fingerprint();
    expect(await test.plan(request)).toMatchObject({
      needsConfirm: true,
      plan: { risk: 'danger', patch: expect.stringContaining('+three'), undo: { available: true } },
    });
    expect(await test.performOk(request)).toMatchObject({ undoable: true });
    expect(await test.read('a.txt')).toBe('one\nTWO\n');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.read('a.txt')).toBe('one\nTWO\n');
  });

  it('works on new files, and deletes one when nothing is left', async () => {
    const test = await TestRepo.create();
    await test.write('new.txt', 'one\ntwo\n');
    await test.performOk(await linesRequest(test, 'discardLines', 'new.txt', added('one')));
    expect(await test.read('new.txt')).toBe('two\n');
    await test.performOk(await linesRequest(test, 'discardLines', 'new.txt', everything));
    expect(await test.read('new.txt')).toBeNull();
    await test.performOk({ type: 'undo' });
    expect(await test.read('new.txt')).toBe('two\n');
  });

  it('leaves staged lines alone', async () => {
    const test = await edited('one\n', 'one\nstaged\n');
    await test.git('add', '--all');
    await test.write('a.txt', 'one\nstaged\nextra\n');
    await test.performOk(await linesRequest(test, 'discardLines', 'a.txt', everything));
    expect(await test.read('a.txt')).toBe('one\nstaged\n');
    expect(await stagedContent(test, 'a.txt')).toBe('one\nstaged\n');
  });

  it('brings back lines of a deleted file', async () => {
    const test = await edited('one\ntwo\n', '');
    await test.remove('a.txt');
    await test.performOk(await linesRequest(test, 'discardLines', 'a.txt', (line) => line.text === 'two'));
    expect(await test.read('a.txt')).toBe('two\n');
  });

  it('doesn’t promise undo for a new file that’s too large', async () => {
    const test = await TestRepo.create();
    await test.write('big.txt', `${'x'.repeat(1000)}\n`.repeat(100));
    const request = await linesRequest(test, 'discardLines', 'big.txt', (_, index) => index === 0);
    expect(await test.plan(request)).toMatchObject({ plan: { undo: { available: false } } });
  });
});
