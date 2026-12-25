import { describe, expect, it } from 'vitest';
import { brokenHistory } from '../helpers/history';

const answer = (text: string | null) => (text!.startsWith('works') ? 'good' : 'bad');

describe('finding the commit that broke something', () => {
  it.each([1, 4, 7])('finds number %i, and goes back at the end', async (broken) => {
    const { test, commits } = await brokenHistory(broken);
    const before = await test.fingerprint();
    await test.performOk({ type: 'bisectStart', good: commits[0]! });
    expect((await test.service.state()).bisect).toMatchObject({ start: 'main', bad: commits[7], good: [commits[0]], suspects: 7 });
    let answers = 0;
    for (;;) {
      const { bisect } = await test.service.state();
      if (bisect!.result) {
        expect(bisect!.result.map((commit) => commit.oid)).toEqual([commits[broken]]);
        break;
      }
      expect(bisect!.checksLeft).toBeGreaterThan(0);
      expect(bisect!.current!.oid).toBe(await test.git('rev-parse', 'HEAD'));
      await test.performOk({ type: 'bisectMark', answer: answer(await test.read('app.txt')) });
      expect(++answers).toBeLessThan(5);
    }
    expect(await test.plan({ type: 'bisectMark', answer: 'good' })).toMatchObject({ ok: false });
    await test.performOk({ type: 'bisectReset' });
    expect((await test.service.state()).bisect).toBeNull();
    expect(await test.fingerprint()).toBe(before);
  });
});
