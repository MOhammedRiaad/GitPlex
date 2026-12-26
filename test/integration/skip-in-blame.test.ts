import { describe, expect, it } from 'vitest';
import type { Blame } from '../../src/shared/types';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const LIST = '.git-blame-ignore-revs';
const who = (blame: Blame) => (blame.status === 'lines' ? { skips: blame.skips, lines: blame.blocks.map(({ commit, lines }) => [commit ? blame.commits[commit]!.subject : null, lines.length]) } : blame.reason);
const everything = [['Write it', 1], ['Format: 100% #1', 1], ['Write it', 1]];

async function formatted(): Promise<{ test: TestRepo; commit: string }> {
  const test = await TestRepo.create();
  await test.commitFile('a.js', 'if (a) {\nb();\n}\n', 'Write it');
  const commit = await test.commitFile('a.js', 'if (a) {\n  b();\n}\n', 'Format: 100% #1');
  return { test, commit };
}

describe('skipping a commit when looking who changed a line', () => {
  it('shows who wrote the line before, also from the usual file without any setting', async () => {
    const { test, commit } = await formatted();
    expect(who(await test.service.blame('a.js', null))).toEqual({ skips: undefined, lines: everything });
    await test.performOk({ type: 'skipInBlame', commit });
    expect(await test.read(LIST)).toBe(`# Format: 100% #1\n${commit}\n`);
    const names = async () => {
      const blame = await test.service.blame('a.js', null);
      return blame.status === 'lines' ? [blame.skips, ...Object.values(blame.commits).map(({ subject }) => subject)] : [];
    };
    expect(await names()).toEqual([true, 'Write it']);
    expect(who(await test.service.blame('a.js', null, false))).toEqual({ skips: false, lines: everything });
    // The way GitHub’s documentation sets it up.
    await test.git('config', 'blame.ignoreRevsFile', LIST);
    expect(await names()).toEqual([true, 'Write it']);
    expect(who(await test.service.blame('a.js', null, false))).toEqual({ skips: false, lines: everything });
  });

  it('can be undone, with a list that’s new and one that was there', async () => {
    const { test, commit } = await formatted();
    await roundTrip(test, { type: 'skipInBlame', commit });
    await test.git('config', 'core.autocrlf', 'false');
    const list = await test.commitFile(LIST, `# Older\r\n${commit}`, 'List');
    await roundTrip(test, { type: 'skipInBlame', commit: list });
    await test.git('checkout', '--quiet', '--', LIST);
    await test.performOk({ type: 'skipInBlame', commit: list });
    expect(await test.read(LIST)).toBe(`# Older\r\n${commit}\r\n# List\r\n${list}\r\n`);
    expect(await test.plan({ type: 'skipInBlame', commit: list })).toMatchObject({ ok: false, problem: '“List” is already on the list.' });
  });

  it('still shows everything when the list is broken, and says when a setting is', async () => {
    const { test } = await formatted();
    await test.write(LIST, 'abc123\n');
    expect(who(await test.service.blame('a.js', null))).toEqual({ skips: 'broken', lines: everything });
    await test.remove(LIST);
    await test.git('config', 'blame.ignoreRevsFile', 'gone.txt');
    // Git insists on that one, also in a terminal.
    expect(who(await test.service.blame('a.js', null))).toContain('blame.ignoreRevsFile');
    expect(who(await test.service.blame('a.js', null, false))).toContain('blame.ignoreRevsFile');
  });

  it('refuses a list that Git can’t read', async () => {
    const { test, commit } = await formatted();
    await test.write(LIST, Buffer.from('\uFEFFx\n', 'utf16le'));
    expect(await test.plan({ type: 'skipInBlame', commit })).toMatchObject({ ok: false, problem: expect.stringContaining('UTF-16') });
    await test.remove(LIST);
    await test.write(`${LIST}/a`, 'x');
    expect(await test.plan({ type: 'skipInBlame', commit })).toMatchObject({ ok: false, problem: expect.stringContaining('a link or a folder') });
    expect(await test.plan({ type: 'skipInBlame', commit: 'a'.repeat(40) })).toMatchObject({ ok: false, problem: 'That commit wasn’t found.' });
  });

  it('says when the commit is on another branch', async () => {
    const { test, commit } = await formatted();
    await test.git('reset', '--quiet', '--hard', 'HEAD~1');
    expect(await test.plan({ type: 'skipInBlame', commit })).toMatchObject({ ok: true, plan: { warnings: [expect.stringContaining('isn’t part of the current branch')] } });
  });
});
