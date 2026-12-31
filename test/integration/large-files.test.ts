import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HUGE_FILE, readLargeFiles } from '../../src/core/git/largeFiles';
import { roundTrip } from '../helpers/roundTrip';
import { hasLfs, lfsUploadsToFolders } from '../helpers/lfs';
import { TestRepo } from '../helpers/testRepo';

const track = { type: 'trackLargeFiles', pattern: '*.bin' } as const;

describe.runIf(hasLfs)('storing large files with Git LFS', () => {
  it('sets it up, moves matching files, and stops again', async () => {
    const test = await TestRepo.create();
    await test.commitFile('media/a.bin', 'content\n');
    expect(await readLargeFiles(test.repo)).toMatchObject({ version: expect.stringMatching(/^\d/), patterns: [], uploads: 'missing' });
    expect(await test.plan(track)).toMatchObject({ plan: { files: { paths: ['media/a.bin'] } } });
    await test.performOk(track);
    expect(await readLargeFiles(test.repo)).toMatchObject({ patterns: ['*.bin'], uploads: 'ready' });
    expect((await test.service.state()).staged.map((file) => file.path)).toEqual(['.gitattributes']);
    await test.performOk({ type: 'commit', message: 'Move', amend: false, all: false });
    await test.write('media/a.bin', 'new content\n');
    await test.performOk({ type: 'commit', message: 'Use LFS', amend: false, all: true });
    expect(await test.git('show', 'HEAD:media/a.bin')).toContain('git-lfs');
    expect(await readLargeFiles(test.repo)).toMatchObject({ files: 1, placeholders: 0 });
    expect(await test.plan(track)).toMatchObject({ ok: false });

    await test.performOk({ type: 'untrackLargeFiles', pattern: '*.bin' });
    expect((await readLargeFiles(test.repo)).patterns).toEqual([]);
  });

  it('can be undone', async () => {
    const test = await TestRepo.create();
    await roundTrip(test, track);
  });

  it.each(['my videos/*.mp4', 'media/**', 'a[1].bin', 'größe.psd'])('takes the pattern %j, and gives it back', async (pattern) => {
    const test = await TestRepo.create();
    await test.performOk({ type: 'trackLargeFiles', pattern });
    expect((await readLargeFiles(test.repo)).patterns).toEqual([pattern]);
    await test.performOk({ type: 'untrackLargeFiles', pattern });
    expect((await readLargeFiles(test.repo)).patterns).toEqual([]);
  });

  it.runIf(lfsUploadsToFolders)('downloads what’s only there as a placeholder', async () => {
    const remote = await TestRepo.create({ bare: true });
    const test = await TestRepo.create();
    await test.git('remote', 'add', 'origin', remote.root);
    await test.performOk(track);
    await test.commitFile('a.bin', 'content\n');
    await test.git('push', '--quiet', '--set-upstream', 'origin', 'main');
    process.env['GIT_LFS_SKIP_SMUDGE'] = '1';
    const copy = await TestRepo.clone(test).finally(() => delete process.env['GIT_LFS_SKIP_SMUDGE']);
    await copy.git('remote', 'set-url', 'origin', remote.root);
    // Without LFS set up for the user, a clone has the placeholders as normal files.
    const before = await readLargeFiles(copy.repo);
    expect(before).toMatchObject({ files: 1, uploads: 'missing' });
    expect(await copy.read('a.bin')).toContain('git-lfs');
    await copy.performOk({ type: 'downloadLargeFiles' });
    expect(await copy.read('a.bin')).toBe('content\n');
    expect(await readLargeFiles(copy.repo)).toMatchObject({ files: 1, placeholders: 0, uploads: 'ready' });
    expect(await copy.plan({ type: 'downloadLargeFiles' })).toMatchObject({ ok: false });
  });

  it('doesn’t get in the way of a check someone else set up', async () => {
    const test = await TestRepo.create();
    await test.performOk({ type: 'addHook', name: 'pre-push', command: 'echo hi' });
    expect((await readLargeFiles(test.repo)).uploads).toBe('blocked');
    expect(await test.plan(track)).toMatchObject({ ok: false, problem: expect.stringContaining('check') });
  });
});

describe('files over 50 MB', () => {
  it('get a warning before they go into the history', async () => {
    const test = await TestRepo.create();
    // Only its size matters, so it doesn’t take up space.
    const file = await open(join(test.root, 'video.mp4'), 'w');
    await file.truncate(HUGE_FILE + 1);
    await file.close();
    const huge = { risk: 'caution', files: { paths: ['video.mp4'] }, warnings: [expect.stringContaining('Git LFS')] };
    expect(await test.plan({ type: 'stage', paths: ['video.mp4', 'README.md'] })).toMatchObject({ needsConfirm: true, plan: huge });
    expect(await test.plan({ type: 'commit', message: 'x', amend: false, all: true })).toMatchObject({ plan: huge });
    await test.write('.gitattributes', '*.mp4 filter=lfs\n');
    expect(await test.plan({ type: 'stage', paths: ['video.mp4'] })).toMatchObject({ plan: { risk: 'routine', warnings: [] } });
  });
});
