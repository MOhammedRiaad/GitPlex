import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { versionAtLeast } from '../../src/core/git/parsers';
import { TestRepo } from '../helpers/testRepo';

const onto = (source: string) => ({ type: 'merge', source, strategy: 'rebase' }) as const;

/** On `mine`, which has a commit that main doesn’t have, and the other way round. */
async function diverged() {
  const test = await TestRepo.create();
  await test.git('switch', '--quiet', '-c', 'mine');
  await test.commitFile('mine.txt', 'm', 'Mine');
  await test.git('switch', '--quiet', 'main');
  await test.commitFile('theirs.txt', 't', 'Theirs');
  await test.git('switch', '--quiet', 'mine');
  return test;
}

describe('putting commits on top of another branch', () => {
  it('keeps the history in one line, and undo works', async () => {
    const test = await diverged();
    const planned = await test.plan(onto('main'));
    expect(planned).toMatchObject({ plan: { risk: 'caution', warnings: [], commits: { total: 1, items: [{ subject: 'Mine' }] } } });
    await roundTrip(test, onto('main'));
    expect(await test.git('log', '--format=%s')).toBe('Mine\nTheirs\nInitial commit');
  });

  it('keeps merges', async () => {
    const test = await diverged();
    await test.git('switch', '--quiet', '-c', 'part');
    await test.commitFile('part.txt', 'p', 'Part');
    await test.git('switch', '--quiet', 'mine');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge part', 'part');
    const planned = await test.plan(onto('main'));
    const flag = versionAtLeast(test.repo.gitVersion, 2, 38) ? ['--no-update-refs'] : [];
    expect(planned.ok && planned.plan.steps[0]!.args).toEqual(['rebase', '--rebase-merges', ...flag, 'main']);
    await roundTrip(test, onto('main'));
    expect(await test.git('log', '-1', '--format=%s')).toBe('Merge part');
    expect(await test.git('merge-base', 'mine', 'main')).toBe(await test.git('rev-parse', 'main'));
  });

  it('stops at conflicts, and undo takes back the whole thing', async () => {
    const test = await TestRepo.create();
    await test.makeConflict();
    const before = await test.fingerprint();
    if (test.repo.supports(2, 38)) expect(await test.plan(onto('other'))).toMatchObject({ plan: { files: { paths: ['shared.txt'] } } });
    expect(await test.perform(onto('other'))).toMatchObject({ status: 'conflicts', files: ['shared.txt'] });
    expect(await test.service.state()).toMatchObject({ inProgress: 'rebase' });
    await test.write('shared.txt', 'both\n');
    await test.performOk({ type: 'stage', paths: ['shared.txt'] });
    await test.performOk({ type: 'continue' });
    expect(await test.git('log', '--format=%s')).toBe('Ours\nTheirs\nBase\nInitial commit');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('says so when commits are already on a remote, or when there are none', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('branch', 'old');
    await local.commitFile('a.txt', 'a', 'Pushed');
    await local.git('push', '--quiet');
    await local.git('switch', '--quiet', 'old');
    expect(await local.plan(onto('main'))).toMatchObject({ plan: { risk: 'safe', summary: expect.stringContaining('forward') } });
    await local.commitFile('b.txt', 'b', 'Mine');
    await local.git('push', '--quiet', '--set-upstream', 'origin', 'old');
    expect(await local.plan(onto('main'))).toMatchObject({ plan: { warnings: [expect.stringContaining('already on a remote')] } });
  });

  it('takes uncommitted changes along, and needs a branch', async () => {
    const test = await diverged();
    await test.write('mine.txt', 'edited');
    const main = await test.git('rev-parse', 'main');
    await test.performOk(onto('main'));
    expect(await test.git('merge-base', 'main', 'HEAD')).toBe(main);
    expect(await test.read('mine.txt')).toBe('edited');
    expect(await test.git('stash', 'list')).toBe('');
    await test.performOk({ type: 'undo' });
    await test.git('checkout', '--', '.');
    await test.git('switch', '--quiet', '--detach');
    expect(await test.plan(onto('main'))).toMatchObject({ ok: false, problem: 'You’re not on a branch.' });
  });
});
