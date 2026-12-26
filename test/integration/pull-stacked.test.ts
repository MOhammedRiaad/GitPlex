import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { versionAtLeast } from '../../src/core/git/parsers';
import { GitRunner } from '../../src/core/git/runner';
import { TestRepo } from '../helpers/testRepo';

const supported = versionAtLeast(await new GitRunner().version('.'), 2, 38);
let local: TestRepo;
const pull = (along?: boolean): OperationRequest => ({ type: 'pull', strategy: 'rebase', ...(along === undefined ? {} : { along }) });

beforeEach(async () => {
  const pair = await TestRepo.withRemote();
  local = pair.local;
  const other = await TestRepo.clone(pair.remote);
  await other.commitFile('theirs', 'x\n');
  await other.git('push', '--quiet');
  await local.commitFile('one', '1\n');
  await local.git('branch', 'part');
  await local.commitFile('two', '2\n');
  await local.git('fetch', '--quiet');
});
const part = async () => (await local.git('merge-base', 'part', 'main')) === (await local.git('rev-parse', 'part'));

describe('pulling with a rebase', () => {
  it.runIf(supported)('takes branches along that are built on your commits', async () => {
    expect(await local.plan(pull())).toMatchObject({ ok: true, plan: { stacked: ['part'], warnings: expect.arrayContaining(['“part” keeps the old commits.']) } });
    expect(await local.plan(pull(true))).toMatchObject({ ok: true, plan: { steps: [{ command: 'git -c rebase.updateRefs=true pull --rebase' }] } });
    const before = await local.fingerprint();
    await local.performOk(pull(true));
    expect(await part()).toBe(true);
    expect(await local.git('ls-tree', '--name-only', 'part')).toBe('README.md\none\ntheirs');
    await local.performOk({ type: 'undo' });
    expect(await local.fingerprint()).toBe(before);
  });

  it.runIf(supported)('leaves them where they are without a yes, whatever the settings say', async () => {
    await local.git('config', 'rebase.updateRefs', 'true');
    const old = await local.git('rev-parse', 'part');
    await local.performOk(pull());
    expect(await local.git('rev-parse', 'part')).toBe(old);
  });

  it('doesn’t offer it for a merge, or without other branches', async () => {
    expect(await local.plan({ type: 'pull', strategy: 'merge' })).toMatchObject({ ok: true, plan: { stacked: [], steps: [{ command: 'git pull --no-rebase --no-edit' }] } });
    await local.git('branch', '--quiet', '-D', 'part');
    expect(await local.plan(pull())).toMatchObject({ ok: true, plan: { stacked: [], steps: [{ command: 'git pull --rebase' }] } });
  });

  it('keeps merges', async () => {
    await local.git('switch', '--quiet', '--create', 'side', 'part');
    await local.commitFile('side', 's\n');
    await local.git('switch', '--quiet', 'main');
    await local.git('merge', '--quiet', '--no-ff', '-m', 'Merge side', 'side');
    expect(await local.plan(pull())).toMatchObject({ ok: true, plan: { steps: [{ command: expect.stringContaining('pull --rebase=merges') }] } });
    await local.performOk(pull());
    expect(await local.git('log', '-1', '--format=%s', '--merges')).toBe('Merge side');
    expect(await local.git('rev-list', '--count', '@{upstream}..HEAD')).toBe('4');
  });
});
