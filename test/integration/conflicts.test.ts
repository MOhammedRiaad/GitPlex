import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const merge = { type: 'merge', source: 'other', strategy: 'auto' } as const;

async function conflicted() {
  const test = await TestRepo.create();
  await test.makeConflict();
  const before = await test.fingerprint();
  const result = await test.perform(merge);
  expect(result).toMatchObject({ status: 'conflicts', files: ['shared.txt'] });
  return { test, before };
}

describe('conflicts', () => {
  it('are reported, and abort goes back to the start', async () => {
    const { test, before } = await conflicted();
    expect(await test.service.state()).toMatchObject({ inProgress: 'merge', undo: { label: 'Merge other' } });
    await test.performOk({ type: 'abort' });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).undo).toBeNull();
  });

  it('can be undone right away', async () => {
    const { test, before } = await conflicted();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    expect(await test.service.state()).toMatchObject({ inProgress: null, undo: null, redo: null });
  });

  it('are resolved, finished and undone as one action', async () => {
    const { test, before } = await conflicted();
    expect(await test.plan({ type: 'stage', paths: ['shared.txt'] })).toMatchObject({ needsConfirm: true });
    expect(await test.plan({ type: 'continue' })).toMatchObject({ ok: false });
    await test.write('shared.txt', 'both\n');
    await test.performOk({ type: 'stage', paths: ['shared.txt'] });
    expect((await test.performOk({ type: 'continue' })).undoable).toBe(true);
    const after = await test.fingerprint();
    expect((await test.git('log', '-1', '--format=%P')).split(' ')).toHaveLength(2);
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'redo' });
    expect(await test.fingerprint()).toBe(after);
  });

  it('can be finished with your own message', async () => {
    const { test } = await conflicted();
    await test.write('shared.txt', 'both\n');
    await test.performOk({ type: 'stage', paths: ['shared.txt'] });
    await test.performOk({ type: 'commit', message: 'Join both', amend: false, all: false });
    expect(await test.git('log', '-1', '--format=%s')).toBe('Join both');
    expect((await test.service.state()).undo?.label).toBe('Merge other');
  });

  it('from a squash merge can be undone too', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    const before = await test.fingerprint();
    expect(await test.perform({ ...merge, strategy: 'squash' })).toMatchObject({ status: 'conflicts' });
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('that started in a terminal can be aborted here', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    const before = await test.fingerprint();
    await test.git('merge', 'other').catch(() => undefined);
    await test.performOk({ type: 'abort' });
    expect(await test.fingerprint()).toBe(before);
  });
});
