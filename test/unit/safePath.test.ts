import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeRef, isPathInside, mapLimit, resolveContained } from '../../src/core/git/safePath';

describe('isPathInside', () => {
  it.each([
    ['project', true],
    ['project/a/b', true],
    ['project/..env', true],
    ['project/../other', false],
    ['project/..', false],
    ['projects', false],
  ])('knows whether %s is in the project', (path, inside) => {
    expect(isPathInside(join(tmpdir(), 'project'), join(tmpdir(), path))).toBe(inside);
  });
});

describe('resolveContained', () => {
  let folder: string;
  beforeAll(async () => {
    folder = await realpath(await mkdtemp(join(tmpdir(), 'gitplex-safe-')));
    await mkdir(join(folder, 'project/real'), { recursive: true });
    await mkdir(join(folder, 'outside'));
    await writeFile(join(folder, 'project/real/a.txt'), 'a');
    // Windows lets everyone make junctions, but not other links.
    await symlink(join(folder, 'outside'), join(folder, 'project/link'), 'junction');
    await symlink(join(folder, 'project/real'), join(folder, 'project/inner'), 'junction');
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  it.each([
    ['real/a.txt', {}, true],
    ['real/new/deep.txt', {}, true],
    ['inner/a.txt', {}, true],
    ['link/new.txt', {}, false],
    ['link', { noFollowLeaf: true }, false],
    ['../outside/x', {}, false],
  ])('follows the folders of %s', async (path, options, inside) => {
    expect(await resolveContained(join(folder, 'project'), path, options)).toMatchObject({ inside, path: join(folder, 'project', path) });
  });
});

describe('assertSafeRef', () => {
  it('only lets through what Git can’t take for something else', () => {
    expect(assertSafeRef('refs/heads/main')).toBe('refs/heads/main');
    for (const value of ['', '--all', 'a\nb', 'a\0b']) expect(() => assertSafeRef(value, 'commit')).toThrow('Invalid commit.');
  });
});

describe('mapLimit', () => {
  it('keeps the order, and never runs more than the limit at once', async () => {
    let [running, most] = [0, 0];
    const result = await mapLimit([5, 1, 4, 2, 3], 2, async (delay) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, delay));
      running--;
      return delay * 10;
    });
    expect(result).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
    expect(await mapLimit([], 2, async () => 1)).toEqual([]);
  });
});
