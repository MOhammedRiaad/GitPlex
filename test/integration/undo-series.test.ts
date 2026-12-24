import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

describe('a series of actions', () => {
  it('can be undone and redone all the way', async () => {
    const test = await TestRepo.create();
    const snapshots = [await test.fingerprint()];
    const run = async (request: OperationRequest) => {
      await test.performOk(request);
      snapshots.push(await test.fingerprint());
    };
    await run({ type: 'createBranch', name: 'work', checkout: true });
    await run({ type: 'renameBranch', from: 'work', to: 'work2' });
    await run({ type: 'switchBranch', branch: 'main' });
    await run({ type: 'merge', source: 'work2', strategy: 'auto' }).catch(() => undefined);
    await run({ type: 'deleteBranch', branch: 'work2', force: false });

    for (let i = snapshots.length - 2; i >= 0; i--) {
      await test.performOk({ type: 'undo' });
      expect(await test.fingerprint()).toBe(snapshots[i]);
    }
    expect((await test.service.state()).undo).toBeNull();
    for (let i = 1; i < snapshots.length; i++) {
      await test.performOk({ type: 'redo' });
      expect(await test.fingerprint()).toBe(snapshots[i]);
    }
    expect((await test.service.state()).redo).toBeNull();
  });

  it('forgets redo after something new', async () => {
    const test = await TestRepo.create();
    await test.performOk({ type: 'createBranch', name: 'a', checkout: false });
    await test.performOk({ type: 'undo' });
    expect((await test.service.state()).redo?.label).toBe('Create branch a');
    await test.performOk({ type: 'createBranch', name: 'b', checkout: false });
    expect(await test.service.state()).toMatchObject({ redo: null, undo: { label: 'Create branch b' } });
    expect(await test.plan({ type: 'redo' })).toMatchObject({ ok: false });
  });
});
