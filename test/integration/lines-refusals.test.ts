import { describe, expect, it } from 'vitest';
import { linesRequest, stagedContent } from '../helpers/lines';
import { TestRepo } from '../helpers/testRepo';

const everything = () => true;

async function edited(before: string, after: string, path = 'a.txt') {
  const test = await TestRepo.create();
  await test.commitFile(path, before);
  await test.write(path, after);
  return test;
}

describe('when lines can’t be chosen', () => {
  it('does nothing when the file changed in the meantime', async () => {
    const test = await edited('one\n', 'one\ntwo\n');
    const request = await linesRequest(test, 'stageLines', 'a.txt', everything);
    const planned = await test.plan(request);
    if (!planned.ok) throw new Error();
    await test.write('a.txt', 'one\nother\n');
    expect(await test.service.execute(request, planned.plan.fingerprint)).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('changed since you chose'),
    });
    expect(await stagedContent(test, 'a.txt')).toBe('one\n');
  });

  it('says why', async () => {
    const test = await edited('one\n', 'one\n');
    const diff = (path: string, side: 'staged' | 'unstaged' = 'unstaged') => test.service.fileDiff(path, side);
    expect(await diff('a.txt')).toEqual({ status: 'none' });

    await test.write('image.bin', Buffer.from([0, 1, 2, 0]));
    await test.write('empty.txt', '');
    await test.write('huge.txt', 'line\n'.repeat(3001));
    await test.write('giant.txt', 'x'.repeat(1024 * 1024 + 1));
    expect(await diff('image.bin')).toMatchObject({ reason: expect.stringContaining('isn’t text') });
    expect(await diff('empty.txt')).toMatchObject({ reason: expect.stringContaining('No lines changed') });
    expect(await diff('huge.txt')).toMatchObject({ reason: expect.stringContaining('too many') });
    expect(await diff('giant.txt')).toMatchObject({ reason: expect.stringContaining('too many') });

    const inner = await TestRepo.create();
    await test.runner.run(test.root, ['clone', '--quiet', inner.root, 'nested']);
    expect(await diff('nested/')).toMatchObject({ reason: expect.stringContaining('another repository') });
    await test.git('update-index', '--add', '--cacheinfo', `120000,${await test.git('hash-object', '-w', 'a.txt')},link`);
    expect(await diff('link', 'staged')).toMatchObject({ reason: expect.stringContaining('link') });
  });

  it('works while a merge has conflicts in other files', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    await test.write('README.md', 'hello\nmore\n');
    expect(await test.perform({ type: 'merge', source: 'other', strategy: 'auto' })).toMatchObject({ status: 'conflicts' });
    expect(await test.service.fileDiff('shared.txt', 'unstaged')).toEqual({ status: 'none' });
    await test.performOk(await linesRequest(test, 'stageLines', 'README.md', everything));
    expect(await stagedContent(test, 'README.md')).toBe('hello\nmore\n');
  });
});
