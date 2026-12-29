import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

describe('when undo isn’t safe', () => {
  it('refuses after a branch moved outside GitPlex', async () => {
    const test = await TestRepo.create();
    await test.write('a.txt', 'a');
    await test.performOk({ type: 'commit', message: 'A', amend: false, all: true });
    await test.commitFile('b.txt', 'b');
    const before = await test.fingerprint();
    expect(await test.plan({ type: 'undo' })).toMatchObject({ ok: false, problem: expect.stringContaining('changed') });
    expect(await test.fingerprint()).toBe(before);
  });

  it('refuses while another merge is in progress', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    await test.performOk({ type: 'createBranch', name: 'x', checkout: false });
    await test.git('merge', 'other').catch(() => undefined);
    expect(await test.plan({ type: 'undo' })).toMatchObject({ ok: false, problem: 'A merge is in progress.' });
  });

  it('warns when the commits are already on a remote', async () => {
    const { local } = await TestRepo.withRemote();
    await local.write('a.txt', 'a');
    await local.performOk({ type: 'commit', message: 'A', amend: false, all: true });
    await local.performOk({ type: 'push', force: false });
    const planned = await local.plan({ type: 'undo' });
    expect(planned).toMatchObject({ ok: true, plan: { risk: 'caution' } });
  });

  it('does nothing when the repository changed after the preview', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'edit\n');
    await test.performOk({ type: 'discard', paths: ['README.md'] });
    const planned = await test.plan({ type: 'undo' });
    await test.write('README.md', 'typed while reading the preview\n');
    const result = await test.service.execute({ type: 'undo' }, planned.ok ? planned.plan.fingerprint : '');
    expect(result.status).toBe('changed');
    expect(await test.read('README.md')).toBe('typed while reading the preview\n');
  });
});
