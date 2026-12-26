import { chmod, readdir, readFile, rm, stat, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { isIntact, overwrite, packFile } from '../helpers/damage';
import { TestRepo } from '../helpers/testRepo';

let test: TestRepo;

beforeEach(async () => {
  test = await TestRepo.create();
  await test.git('config', 'gc.auto', '0');
  for (const text of ['one\n', 'two\n', 'three\n']) await test.commitFile('a.txt', text, `Write ${text.trim()}`);
  await test.git('gc', '--quiet');
});

const repair = () => test.service.repair({ download: false });

describe('the index of a pack', () => {
  const again = 'Built the table of contents of a large file with history again.';

  it('is built again when it’s gone', async () => {
    await rm(await packFile(test, 'idx'));
    expect((await test.service.check()).problems).toContain('A file that holds many parts of the history');
    expect(await repair()).toMatchObject({ problems: [], fixed: [again] });
    expect(isIntact(test)).toBe(true);
  });

  it.each([0, 500, 1100, 'the end', 'empty'])('is built again when it’s damaged at %s', async (at) => {
    const index = await packFile(test, 'idx');
    const { size } = await stat(index);
    if (at === 'empty') await truncate(index);
    else await overwrite(index, typeof at === 'number' ? at : size - 24);
    expect((await test.service.check()).problems).toContain('A file that holds many parts of the history');
    const result = await repair();
    expect(result).toMatchObject({ problems: [], fixed: [again] });
    expect(result.kept).not.toBeNull();
    expect(isIntact(test)).toBe(true);
    expect((await test.git('count-objects', '-v')).match(/garbage: (\d+)/)![1]).toBe('0');
  });
});

it('gets the good parts out of a damaged pack', async () => {
  const pack = await packFile(test, 'pack');
  // Near the end, so there’s something good before it.
  await overwrite(pack, (await readFile(pack)).length - 60);
  const result = await repair();
  expect(result.fixed).toEqual(expect.arrayContaining(['Moved a damaged file with history out of the way.', 'Got the parts out of it that are still good.']));
  expect(result.kept).not.toBeNull();
  expect(await test.read('a.txt')).toBe('three\n');
  expect(await test.git('log', '--format=%s')).toBe('Write three\nWrite two\nWrite one\nInitial commit');
});

describe('files that only make Git faster', () => {
  beforeEach(async () => {
    await test.git('commit-graph', 'write', '--reachable');
    await test.git('multi-pack-index', 'write');
  });

  it('are fine when they’re fine', async () => {
    expect((await test.service.check()).problems).toEqual([]);
  });

  it.each([
    ['info/commit-graph', 0],
    ['info/commit-graph', 1200],
    ['pack/multi-pack-index', 0],
    ['pack/multi-pack-index', 1100],
  ])('move out of the way when %s is damaged at %s', async (name, at) => {
    const file = join(test.repo.commonDir, 'objects', name);
    await chmod(file, 0o644);
    await overwrite(file, at);
    expect((await test.service.check()).problems).toEqual(['A file that makes Git faster']);
    const result = await repair();
    expect(result).toMatchObject({ problems: [], fixed: [expect.stringMatching(/only makes Git faster/)] });
    expect(await readdir(join(result.kept!, 'objects'))).not.toEqual([]);
    expect(await test.git('log', '--format=%s', '-1')).toBe('Write three');
    expect(isIntact(test)).toBe(true);
  });
});
