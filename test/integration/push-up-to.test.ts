import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

const push = (upTo: string) => ({ type: 'push', force: false, upTo }) as const;

async function ahead() {
  const { local, remote } = await TestRepo.withRemote();
  const commits: string[] = [];
  for (const name of ['one', 'two', 'three']) commits.push(await local.commitFile(`${name}.txt`, name, name));
  return { local, remote, commits };
}

describe('pushing up to a commit', () => {
  it('uploads the older ones and keeps the newer ones', async () => {
    const { local, remote, commits } = await ahead();
    const planned = await local.plan(push(commits[1]!));
    expect(planned).toMatchObject({ ok: true, plan: { commits: { total: 2 }, summary: expect.stringContaining('The newer commit stays on your computer') } });
    await local.performOk(push(commits[1]!));
    expect(await remote.git('rev-parse', 'main')).toBe(commits[1]);
    expect((await local.service.state()).head).toMatchObject({ ahead: 1, behind: 0 });
    expect(await local.plan(push(commits[0]!))).toMatchObject({ ok: false, problem: '“one” is already pushed.' });
    await local.performOk({ type: 'push', force: false });
    expect(await remote.git('rev-parse', 'main')).toBe(commits[2]);
  });

  it('publishes a branch that isn’t on the remote yet, and links it', async () => {
    const { local, remote, commits } = await ahead();
    await local.git('switch', '--quiet', '--no-track', '-c', 'topic/a');
    expect(await local.plan(push(commits[0]!))).toMatchObject({ ok: true, plan: { title: 'Publish branch', commits: { total: 1 } } });
    await local.performOk(push(commits[0]!));
    expect(await remote.git('rev-parse', 'topic/a')).toBe(commits[0]);
    expect((await local.service.state()).head).toMatchObject({ upstream: 'origin/topic/a', ahead: 2, behind: 0 });
  });

  it('goes to the branch it’s linked with when that has another name', async () => {
    const { local, remote, commits } = await ahead();
    await local.git('branch', '--move', 'main', 'mine');
    await local.performOk(push(commits[0]!));
    expect(await remote.git('for-each-ref', '--format=%(refname) %(objectname)')).toBe(`refs/heads/main ${commits[0]}`);
  });

  it('refuses commits of other branches, new work on the remote, and force', async () => {
    const { local, remote, commits } = await ahead();
    await local.git('switch', '--quiet', '-c', 'other', 'HEAD~2');
    const elsewhere = await local.commitFile('other.txt', 'x', 'other');
    await local.git('switch', '--quiet', 'main');
    expect(await local.plan(push(elsewhere))).toMatchObject({ ok: false, problem: 'That commit isn’t part of the current branch.' });
    expect(await local.plan({ ...push(commits[0]!), force: true })).toMatchObject({ ok: false, problem: expect.stringContaining('force push') });
    const colleague = await TestRepo.clone(remote);
    await colleague.commitFile('theirs.txt', 'x', 'theirs');
    await colleague.git('push', '--quiet', 'origin', 'main');
    await local.git('fetch', '--quiet');
    expect(await local.plan(push(commits[0]!))).toMatchObject({ ok: false, suggestion: 'Pull first, then push again.' });
  });
});
