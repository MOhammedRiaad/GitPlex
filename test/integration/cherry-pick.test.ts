import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

describe('copying a commit', () => {
  it('adds the same change here, and undo and redo are exact', async () => {
    const test = await TestRepo.create();
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('one.txt', 'one\n', 'One');
    const two = await test.commitFile('two.txt', 'two\n', 'Two');
    await test.git('switch', '--quiet', 'main');
    await roundTrip(test, { type: 'cherryPick', commit: two });
    expect(await test.read('two.txt')).toBe('two\n');
    expect(await test.read('one.txt')).toBeNull();
    // Now the change is here already, under another ID.
    if (test.repo.supports(2, 40)) expect(await test.plan({ type: 'cherryPick', commit: two })).toMatchObject({ ok: false });
  });

  it('copies everything from a merge', async () => {
    const test = await TestRepo.create();
    const start = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', '-c', 'side');
    await test.commitFile('side.txt', 'side\n');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-ff', '--no-edit', 'side');
    const merge = await test.git('rev-parse', 'HEAD');
    await test.git('switch', '--quiet', '-c', 'old', start);
    await test.performOk({ type: 'cherryPick', commit: merge });
    expect(await test.read('side.txt')).toBe('side\n');
  });

  it('predicts conflicts, names both sides, and can be skipped', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    const commit = await test.git('rev-parse', 'other');
    const before = await test.fingerprint();
    const planned = await test.plan({ type: 'cherryPick', commit });
    if (test.repo.supports(2, 40)) expect(planned).toMatchObject({ plan: { risk: 'caution', files: { paths: ['shared.txt'] } } });
    expect(await test.perform({ type: 'cherryPick', commit })).toMatchObject({ status: 'conflicts' });
    expect(await test.service.state()).toMatchObject({ inProgress: 'cherry-pick', sides: { ours: 'main', theirs: '“Theirs”' } });

    // Keeping only our side leaves nothing to commit, so finishing would fail.
    await test.performOk({ type: 'resolve', paths: ['shared.txt'], side: 'ours' });
    expect(await test.plan({ type: 'continue' })).toMatchObject({ ok: false, suggestion: 'Skip this commit instead.' });
    await test.performOk({ type: 'skip' });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).undo).toBeNull();
  });

  it('is finished after resolving, and undone as one action', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    const commit = await test.git('rev-parse', 'other');
    const before = await test.fingerprint();
    await test.perform({ type: 'cherryPick', commit });
    await test.performOk({ type: 'resolve', paths: ['shared.txt'], side: 'theirs' });
    await test.performOk({ type: 'continue' });
    expect(await test.git('log', '-1', '--format=%s')).toBe('Theirs');
    expect(await test.read('shared.txt')).toBe('theirs\n');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });
});
