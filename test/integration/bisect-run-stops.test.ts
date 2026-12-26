import { describe, expect, it } from 'vitest';
import { readBisectSnapshot } from '../../src/core/git/bisect';
import { readStopPoint, takeBackLast } from '../../src/core/git/checkCommand';
import type { OperationRequest } from '../../src/shared/types';
import { brokenHistory } from '../helpers/history';
import { TestRepo } from '../helpers/testRepo';

const run = (command: string): OperationRequest => ({ type: 'bisectRun', command });

async function started(broken = 5) {
  const { test, commits } = await brokenHistory(broken);
  const before = await test.fingerprint();
  await test.performOk({ type: 'bisectStart', good: commits[0]! });
  return { test, commits, before };
}

/** Some installations of Git have no “sleep”. */
const wait = (ms: number) => `node -e "setTimeout(() => {}, ${ms})"`;
const result = async (test: TestRepo) => (await test.service.state()).bisect!.result?.map(({ oid }) => oid);

describe('a command that can’t say whether a version works', () => {
  it.each([
    ['a program that isn’t there', 'no-such-program --all', /no-such-program/],
    ['a typo in the command', 'grep "works app.txt', /quote|unterminated|unexpected/i],
  ])('stops at %s, and doesn’t blame a commit', async (_, command, output) => {
    const { test, commits } = await started();
    const before = await test.fingerprint();
    const stopped = await test.perform(run(command));
    expect(stopped).toMatchObject({ status: 'failed', message: expect.stringContaining('couldn’t run'), output: expect.stringMatching(output) });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).bisect).toMatchObject({ bad: commits[7], good: [commits[0]] });
    expect(await test.read('.git/git-ui-check')).toBeNull();
    await test.performOk(run('grep -q works app.txt'));
    expect(await result(test)).toEqual([commits[5]]);
  });

  it('stops when the command breaks off, and carries on after an answer', async () => {
    const { test, commits } = await started(5);
    const command = 'grep -q "^5$" app.txt && { printf "\\033[31mboom\\033[0m\\n"; exit 139; }; grep -q works app.txt';
    expect(await test.perform(run(command))).toMatchObject({ status: 'failed', message: expect.stringContaining('139'), output: 'boom' });
    expect((await test.service.state()).bisect!.current!.oid).toBe(commits[5]);
    await test.performOk({ type: 'bisectMark', answer: 'bad' });
    if (!(await result(test))) await test.performOk(run(command));
    expect(await result(test)).toEqual([commits[5]]);
  });

  it.each([128, 253, 254, 255])('takes the code %i for breaking off too', async (code) => {
    const { test, commits } = await started();
    expect(await test.perform(run(`exit ${code}`))).toMatchObject({ status: 'failed', message: expect.stringContaining('broke off') });
    expect((await test.service.state()).bisect).toMatchObject({ bad: commits[7], good: [commits[0]] });
  });

  it('shows only the end of long output', async () => {
    const { test } = await started();
    const stopped = await test.perform(run('i=0; while [ $i -lt 2000 ]; do echo "line $i"; i=$((i+1)); done; exit 200'));
    expect(stopped.status === 'failed' && stopped.output).toMatch(/line 1999$/);
    expect(stopped.status === 'failed' && stopped.output!.length).toBeLessThanOrEqual(4000);
  });

  it('can be stopped, and the search goes on from there', { timeout: 60_000 }, async () => {
    const { test, commits } = await started();
    const planned = await test.plan(run(wait(30_000)));
    if (!planned.ok) throw new Error(planned.problem);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1500);
    const begin = Date.now();
    expect(await test.service.execute(run(wait(30_000)), planned.plan.fingerprint, stop.signal)).toMatchObject({ status: 'failed', message: 'Cancelled.' });
    expect(Date.now() - begin).toBeLessThan(20_000);
    expect((await test.service.state()).bisect).toMatchObject({ bad: commits[7], good: [commits[0]] });
    await test.performOk(run('grep -q works app.txt'));
    expect(await result(test)).toEqual([commits[5]]);
  });

  it('takes back an answer that only came from stopping', async () => {
    const { test, commits } = await started();
    await test.performOk({ type: 'bisectMark', answer: 'good' });
    const snapshot = (await readBisectSnapshot(test.repo))!;
    // One answer that counts, and one that Git noted while everything stopped.
    await test.git('bisect', 'bad');
    const stop = readStopPoint(test.repo);
    const before = await test.service.state();
    await test.git('bisect', 'bad');
    await takeBackLast(test.repo, snapshot, stop);
    const { bisect, head } = await test.service.state();
    expect(bisect).toEqual(before.bisect);
    expect(head.oid).toBe(before.head.oid);
    await test.performOk(run('grep -q works app.txt'));
    expect(await result(test)).toEqual([commits[5]]);
  });

  it('leaves nothing running when it’s stopped', { timeout: 60_000 }, async () => {
    const { test } = await started();
    const command = run(`echo > started.log; ${wait(3000)}; echo > finished.log`);
    const planned = await test.plan(command);
    if (!planned.ok) throw new Error(planned.problem);
    const stop = new AbortController();
    const running = test.service.execute(command, planned.plan.fingerprint, stop.signal);
    await expect.poll(() => test.read('started.log'), { timeout: 20_000 }).not.toBeNull();
    stop.abort();
    expect(await running).toMatchObject({ status: 'failed', message: 'Cancelled.' });
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(await test.read('finished.log')).toBeNull();
  });

  it('says what Git says when the command changes files that are in the way', async () => {
    const { test } = await started();
    expect(await test.perform(run('echo changed >> app.txt'))).toMatchObject({ status: 'failed' });
    await test.performOk({ type: 'undo' });
    expect(await test.git('status', '--porcelain')).toBe('');
  });
});
