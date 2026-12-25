import { chmod } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const all = { type: 'pushAllTags' } as const;
const uploaded = async (test: TestRepo) =>
  (await test.git('ls-remote', '--tags', '--refs', 'origin')).split('\n').filter(Boolean).map((line) => line.split('refs/tags/')[1]);

describe('pushing all tags', () => {
  it('uploads tags, but no branches', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.commitFile('a.txt', 'a\n');
    await local.git('tag', 'v1');
    await local.git('tag', '--annotate', '--message', 'Two', 'v2');
    const main = await remote.git('rev-parse', 'main');
    expect(await local.performOk(all)).toMatchObject({ message: 'All your tags are on origin now.', undoable: false });
    expect(await uploaded(local)).toEqual(['v1', 'v2']);
    expect(await remote.git('rev-parse', 'main')).toBe(main);
    await local.performOk(all);
  });

  it('names the ones that the remote has for other commits, and pushes the rest', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('tag', 'v1');
    await local.git('push', '--quiet', 'origin', 'v1');
    await local.commitFile('a.txt', 'a\n');
    await local.git('tag', '--force', 'v1');
    await local.git('tag', 'v2');
    expect(await local.perform(all)).toMatchObject({
      status: 'failed',
      message: 'Pushed your tags, except v1. The remote uses that name for another commit.',
    });
    expect(await uploaded(local)).toEqual(['v1', 'v2']);
  });

  it('passes on what a check says', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('tag', 'v1');
    await local.write('.git/hooks/pre-push', '#!/bin/sh\necho "Not today" >&2\nexit 1\n');
    await chmod(`${local.root}/.git/hooks/pre-push`, 0o755);
    expect(await local.perform(all)).toMatchObject({ status: 'failed', output: expect.stringContaining('Not today') });
    expect(await uploaded(local)).toEqual([]);
  });

  it('needs tags and a remote', async () => {
    const test = await TestRepo.create();
    expect(await test.plan(all)).toMatchObject({ ok: false, problem: 'There are no tags yet.' });
    await test.git('tag', 'v1');
    expect(await test.plan(all)).toMatchObject({ ok: false, problem: expect.stringContaining('isn’t connected') });
  });
});
