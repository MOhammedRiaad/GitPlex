import { describe, expect, it } from 'vitest';
import { brokenHistory } from '../helpers/history';

describe('looking for a broken commit, less simple cases', () => {
  it('says so when skipped commits make it impossible to tell', async () => {
    const { test, commits } = await brokenHistory();
    await test.performOk({ type: 'bisectStart', good: commits[4]! });
    await test.performOk({ type: 'bisectMark', answer: 'skip' });
    expect(await test.performOk({ type: 'bisectMark', answer: 'skip' })).toMatchObject({ message: 'Skipped this version.' });
    const { bisect } = await test.service.state();
    expect(bisect!.result!.map((commit) => commit.oid).sort()).toEqual(commits.slice(5).sort());
  });

  it('knows right away when there’s only one commit to blame', async () => {
    const { test, commits } = await brokenHistory();
    if (!test.repo.supports(2, 30)) {
      const subject = await test.git('log', '-1', '--format=%s', commits[7]!);
      expect(await test.plan({ type: 'bisectStart', good: commits[6]! })).toMatchObject({ problem: expect.stringContaining(subject) });
      return;
    }
    expect(await test.plan({ type: 'bisectStart', good: commits[6]! })).toMatchObject({
      plan: { summary: expect.stringContaining('Only one commit') },
    });
    await test.performOk({ type: 'bisectStart', good: commits[6]! });
    expect((await test.service.state()).bisect).toMatchObject({ result: [{ oid: commits[7] }] });
    await test.performOk({ type: 'undo' });
    expect(await test.service.state()).toMatchObject({ bisect: null, head: { branch: 'main' } });
  });

  it('accepts a tag, a branch or a short ID, and nothing cleverer', async () => {
    const { test, commits } = await brokenHistory();
    await test.git('tag', 'v1', commits[1]!);
    await test.git('branch', 'old', commits[2]!);
    const start = (good: string) => test.plan({ type: 'bisectStart', good });
    expect(await start(' v1 ')).toMatchObject({ ok: true, plan: { steps: [{ args: ['bisect', 'start', commits[7], commits[1]] }] } });
    expect(await start('old')).toMatchObject({ ok: true });
    expect(await start(commits[3]!.slice(0, 8))).toMatchObject({ ok: true });
    for (const good of ['', '--help', 'HEAD~2', ':/Change', 'deadbeef', commits[7]!]) expect(await start(good)).toMatchObject({ ok: false });
  });

  it('refuses a version from another branch', async () => {
    const { test } = await brokenHistory();
    await test.git('switch', '--quiet', '-c', 'side', 'HEAD~3');
    const other = await test.commitFile('side.txt', 'x\n');
    await test.git('switch', '--quiet', 'main');
    expect(await test.plan({ type: 'bisectStart', good: other })).toMatchObject({ problem: expect.stringContaining('history') });
  });

  it('warns about uncommitted changes, and keeps them', async () => {
    const { test, commits } = await brokenHistory();
    await test.write('notes.txt', 'mine\n');
    expect(await test.plan({ type: 'bisectStart', good: commits[0]! })).toMatchObject({ plan: { risk: 'caution' } });
    await test.performOk({ type: 'bisectStart', good: commits[0]! });
    await test.performOk({ type: 'bisectReset' });
    expect(await test.read('notes.txt')).toBe('mine\n');
  });

  it('can be undone when Git can’t go to the next version', async () => {
    const { test, commits } = await brokenHistory();
    await test.performOk({ type: 'bisectStart', good: commits[0]! });
    const before = await test.fingerprint();
    await test.write('app.txt', 'my own edit\n');
    expect(await test.perform({ type: 'bisectMark', answer: 'good' })).toMatchObject({ status: 'failed' });
    expect(await test.plan({ type: 'bisectMark', answer: 'good' })).toMatchObject({ problem: expect.stringContaining('already answered') });
    await test.performOk({ type: 'undo' });
    expect(await test.read('app.txt')).toBe('my own edit\n');
    await test.git('restore', 'app.txt');
    expect(await test.fingerprint()).toBe(before);
    await test.performOk({ type: 'bisectMark', answer: 'good' });
  });

  it('blocks what would get in the way, and allows the rest', async () => {
    const { test, commits } = await brokenHistory();
    await test.performOk({ type: 'bisectStart', good: commits[0]! });
    await test.write('app.txt', 'edit\n');
    await test.write('new.txt', 'x\n');
    for (const request of [
      { type: 'commit', message: 'x', amend: false, all: true },
      { type: 'switchBranch', branch: 'main' },
      { type: 'bisectStart', good: commits[0]! },
    ] as const) {
      expect(await test.plan(request)).toMatchObject({ ok: false });
    }
    await test.performOk({ type: 'createBranch', name: 'here', checkout: false });
    await test.performOk({ type: 'stash', message: '', untracked: true });
    await test.performOk({ type: 'bisectMark', answer: 'good' });
  });

  it('understands a search that was started in a terminal with other words', async () => {
    const { test, commits } = await brokenHistory(5);
    await test.git('bisect', 'start', '--term-new=slow', '--term-old=fast');
    expect((await test.service.state()).bisect).toMatchObject({ bad: null, good: [], result: null, terms: { bad: 'slow', good: 'fast' } });
    await test.performOk({ type: 'bisectMark', answer: 'bad' });
    await test.git('bisect', 'fast', commits[0]!);
    expect((await test.service.state()).bisect).toMatchObject({ good: [commits[0]], suspects: 7 });
    await test.performOk({ type: 'bisectMark', answer: 'good' });
  });
});
