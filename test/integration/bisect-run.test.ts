import { describe, expect, it } from 'vitest';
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

const result = async (test: TestRepo) => (await test.service.state()).bisect!.result?.map(({ oid }) => oid);

describe('letting a command find the commit that broke something', () => {
  it.each([1, 4, 7])('finds number %i', async (broken) => {
    const { test, commits, before } = await started(broken);
    const { message } = await test.performOk(run('grep -q works app.txt'));
    expect(message).toContain(`Found it: “Change ${broken}” broke it.`);
    expect(await result(test)).toEqual([commits[broken]]);
    expect(await test.read('.git/gitplex-check')).toBeNull();
    expect(await test.plan(run('true'))).toMatchObject({ ok: false, problem: 'The search is finished.' });
    await test.performOk({ type: 'bisectReset' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('can be undone and done again', async () => {
    const { test, commits } = await started();
    const before = await test.fingerprint();
    await test.performOk(run('grep -q works app.txt'));
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).bisect).toMatchObject({ result: null, bad: commits[7], good: [commits[0]] });
    await test.performOk({ type: 'redo' });
    expect(await result(test)).toEqual([commits[5]]);
  });

  it('runs commands with quotes, spaces, variables and several parts as they are', async () => {
    const { test, commits } = await started(3);
    await test.performOk(run(`word='wo'"rks"; grep -q "$word" 'app.txt' && echo "it's fine" > "a b.log"`));
    expect(await result(test)).toEqual([commits[3]]);
    expect(await test.read('a b.log')).toBe("it's fine\n");
  });

  it('answers in the words of a search that calls them something else', async () => {
    const { test, commits } = await brokenHistory(4);
    await test.git('bisect', 'start', '--term-new=slow', '--term-old=fast', commits[7]!, commits[0]!);
    await test.performOk(run('grep -q works app.txt'));
    expect(await result(test)).toEqual([commits[4]]);
  });

  it('leaves out versions that it can’t test', async () => {
    const { test, commits } = await started(5);
    const { message } = await test.performOk(run('grep -q "^[45]$" app.txt && exit 125; grep -q works app.txt'));
    expect(message).toContain('It was one of 3 commits');
    expect((await result(test))!.sort()).toEqual([commits[4], commits[5], commits[6]].sort());
  });

  it.each([
    ['worked', 'true', 'fails on the broken version'],
    ['failed', 'false', 'works on the version that still worked'],
  ])('says so when it %s every time', async (_, command, hint) => {
    const { test } = await started();
    expect((await test.performOk(run(command))).message).toContain(hint);
  });

  it('needs a search, both ends and a command on one line', async () => {
    const { test, commits } = await brokenHistory();
    expect(await test.plan(run('true'))).toMatchObject({ ok: false, problem: 'No search is going on.' });
    await test.git('bisect', 'start');
    expect(await test.plan(run('true'))).toMatchObject({ ok: false, problem: expect.stringContaining('one version that worked') });
    await test.git('bisect', 'bad');
    await test.git('bisect', 'good', commits[0]!);
    expect(await test.plan(run('  '))).toMatchObject({ ok: false, problem: expect.stringContaining('Enter a command') });
    expect(await test.plan(run('a\nb'))).toMatchObject({ ok: false, problem: expect.stringContaining('one line') });
    expect(await test.plan(run('true'))).toMatchObject({ ok: true, plan: { risk: 'caution', steps: [{ args: ['bisect', 'run', 'sh', '-c', 'true'] }] } });
  });
});
