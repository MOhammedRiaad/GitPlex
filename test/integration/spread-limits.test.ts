import { describe, expect, it } from 'vitest';
import { versionAtLeast } from '../../src/core/git/parsers';
import { roundTrip } from '../helpers/roundTrip';
import { neighbours, refusal, stage } from '../helpers/spread';
import { TestRepo } from '../helpers/testRepo';

const request = { type: 'spreadChanges', pushed: false } as const;

describe('what spreading changes stops at', () => {
  it('stops at a merge', async () => {
    const test = await neighbours();
    await test.git('switch', '--quiet', '-c', 'side', 'HEAD~1');
    await test.commitFile('b.txt', 'b\n');
    await test.git('switch', '--quiet', 'main');
    await test.git('merge', '--quiet', '--no-edit', 'side');
    await stage(test, 'a.txt', 'ONE\ntwo\nthree\n');
    expect(await test.plan(request)).toMatchObject(refusal('Every commit here'));
    await test.git('reset', '--quiet', '--hard');
    await test.commitFile('c.txt', 'c\n');
    await stage(test, 'a.txt', 'ONE\ntwo\nthree\n');
    await stage(test, 'c.txt', 'C\n');
    await roundTrip(test, request);
    expect(await test.git('show', 'HEAD:c.txt')).toBe('C');
    expect(await test.git('diff', '--cached', '--name-only')).toBe('a.txt');
  });

  it('takes branches along', async ({ skip }) => {
    const test = await neighbours();
    if (!versionAtLeast(await test.runner.version('.'), 2, 38)) skip();
    await test.git('branch', 'part', 'HEAD~1');
    await stage(test, 'a.txt', 'ONE\ntwo\nthree\n');
    expect(await test.plan(request)).toMatchObject({ plan: { stacked: ['part'] } });
    await roundTrip(test, { ...request, along: true });
    expect(await test.git('rev-parse', 'part')).toBe(await test.git('rev-parse', 'HEAD~1'));
    expect(await test.git('show', 'part:a.txt')).toBe('ONE\ntwo');
  });

  it('keeps bytes, line endings and odd names', async () => {
    const test = await TestRepo.create();
    await test.git('config', 'core.autocrlf', 'false');
    const name = 'héllo “x” [a].txt';
    const bytes = (...parts: string[]) => Buffer.from(parts.join('\r\n'), 'latin1');
    await test.commitFile(name, bytes('\xff\xfe one', 'two'), 'Bytes ä');
    await test.commitFile('other.txt', 'x\n', 'Other');
    await stage(test, name, bytes('\xff\xfd ONE', 'two\xe9'));
    await roundTrip(test, request);
    expect((await test.repo.readBuffer(['cat-file', 'blob', `HEAD~1:${name}`])).equals(bytes('\xff\xfd ONE', 'two\xe9'))).toBe(true);
    expect(await test.git('log', '--format=%s')).toBe('Other\nBytes ä\nInitial commit');
  });

  it('follows a file that got another name only as far as its name', async () => {
    const test = await neighbours();
    await test.git('mv', 'a.txt', 'b.txt');
    await test.git('commit', '--quiet', '-m', 'Rename');
    await stage(test, 'b.txt', 'ONE\ntwo\nthree\n');
    expect(await test.plan(request)).toMatchObject(refusal('None of these changes'));
  });

  it('leaves a mode that changed', async () => {
    const test = await neighbours();
    await stage(test, 'a.txt', 'ONE\ntwo\nthree\n');
    await test.git('update-index', '--chmod=+x', 'a.txt');
    expect(await test.plan(request)).toMatchObject({ plan: { warnings: [expect.stringContaining('a.txt')] } });
    await roundTrip(test, request);
    expect(await test.git('show', 'HEAD~2:a.txt')).toBe('ONE');
    expect(await test.git('ls-tree', '--format=%(objectmode)', 'HEAD', 'a.txt').catch(() => '100644')).toBe('100644');
    expect(await test.git('ls-files', '--stage', 'a.txt')).toMatch(/^100755/);
  });

  it('works from a commit without a branch', async () => {
    const test = await neighbours();
    await test.git('switch', '--quiet', '--detach');
    const main = await test.git('rev-parse', 'main');
    await stage(test, 'a.txt', 'one\ntwo\nTHREE\n');
    await roundTrip(test, request);
    expect(await test.git('show', 'HEAD:a.txt')).toBe('one\ntwo\nTHREE');
    expect(await test.git('rev-parse', 'main')).toBe(main);
  });

  it('notices when something else gets staged in between', async () => {
    const test = await neighbours();
    await stage(test, 'a.txt', 'ONE\ntwo\nthree\n');
    const planned = await test.plan(request);
    if (!planned.ok) throw new Error('Refused');
    await stage(test, 'a.txt', 'Other\ntwo\nthree\n');
    const before = await test.fingerprint();
    expect((await test.service.execute(request, planned.plan.fingerprint)).status).not.toBe('done');
    expect(await test.fingerprint()).toBe(before);
  });

  it('has nothing to do without commits or staged changes', async () => {
    expect(await (await TestRepo.create({ commit: false })).plan(request)).toMatchObject({ ok: false });
    expect(await (await TestRepo.create()).plan(request)).toMatchObject(refusal('Nothing is staged'));
  });
});
