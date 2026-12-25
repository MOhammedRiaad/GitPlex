import { describe, expect, it } from 'vitest';
import { brokenHistory } from '../helpers/history';
import type { TestRepo } from '../helpers/testRepo';

/** What Git itself knows about the search. */
const search = async (test: TestRepo) =>
  JSON.stringify([
    await test.git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/bisect'),
    await test.git('bisect', 'log').catch(() => 'none'),
    (await test.service.state()).bisect,
    await test.fingerprint(),
  ]);

describe('undo while looking for a broken commit', () => {
  it('takes back each step exactly, and redoes it', async () => {
    const { test, commits } = await brokenHistory();
    const states = [await search(test)];
    const steps = [
      { type: 'bisectStart', good: commits[0]! },
      { type: 'bisectMark', answer: 'bad' },
      { type: 'bisectMark', answer: 'skip' },
      { type: 'bisectReset' },
    ] as const;
    for (const step of steps) {
      expect(await test.performOk(step)).toMatchObject({ undoable: true });
      states.push(await search(test));
    }
    expect(new Set(states).size).toBe(4);
    expect(states[4]).toBe(states[0]);
    for (let at = 3; at >= 0; at--) {
      await test.performOk({ type: 'undo' });
      expect(await search(test)).toBe(states[at]);
    }
    await test.performOk({ type: 'redo' });
    expect(await search(test)).toBe(states[1]);
  });

  it('lets Git carry on after an undo', async () => {
    const { test, commits } = await brokenHistory(5);
    await test.performOk({ type: 'bisectStart', good: commits[0]! });
    await test.performOk({ type: 'bisectMark', answer: 'bad' });
    await test.performOk({ type: 'undo' });
    // In a terminal, as if the extension had never been there.
    await test.git('bisect', 'good');
    while (!(await test.service.state()).bisect!.result) {
      await test.git('bisect', (await test.read('app.txt'))!.startsWith('works') ? 'good' : 'bad');
    }
    expect((await test.service.state()).bisect!.result![0]!.oid).toBe(commits[5]);
  });

  it('refuses when someone answered in a terminal since', async () => {
    const { test, commits } = await brokenHistory();
    await test.performOk({ type: 'bisectStart', good: commits[0]! });
    await test.git('bisect', 'bad');
    expect(await test.plan({ type: 'undo' })).toMatchObject({ ok: false, problem: expect.stringContaining('changed after') });
  });
});
