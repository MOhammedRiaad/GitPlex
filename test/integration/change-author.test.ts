import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const change = (commit: string, newer = false, name = 'Zoë O’Neil', email = 'zoe@example.com') =>
  ({ type: 'changeAuthor' as const, commit, name, email, newer });
const authors = (test: TestRepo, count: number) => test.git('log', '--format=%s: %an <%ae> %ad', '--date=raw', `-${count}`);
const dates = (test: TestRepo, count: number) => test.git('log', '--format=%ad', '--date=raw', `-${count}`);

async function commitAs(test: TestRepo, author: string, path: string, message: string): Promise<string> {
  await test.write(path, `${message}\n`);
  await test.git('add', '--all', '--', path);
  await test.git('commit', '--quiet', `--author=${author}`, '--date=1700000000 +0200', '-m', message);
  return test.git('rev-parse', 'HEAD');
}

const ME = 'Work Me <me@work.example>';
const BOB = 'Bob <bob@example.com>';

describe('changing the author', () => {
  it('fixes the latest commit, and leaves staged changes out of it', async () => {
    const test = await TestRepo.create();
    const commit = await commitAs(test, ME, 'a.txt', 'Mine');
    await test.write('a.txt', 'staged\n');
    await test.git('add', 'a.txt');
    await test.write('a.txt', 'edited\n');
    const status = await test.git('status', '--porcelain');
    const tree = await test.git('rev-parse', 'HEAD^{tree}');
    await test.performOk(change(commit));
    expect(await authors(test, 1)).toBe('Mine: Zoë O’Neil <zoe@example.com> 1700000000 +0200');
    expect(await test.git('rev-parse', 'HEAD^{tree}')).toBe(tree);
    expect(await test.git('status', '--porcelain')).toBe(status);
    await test.performOk({ type: 'undo' });
    expect(await test.git('rev-parse', 'HEAD')).toBe(commit);
    expect(await test.git('status', '--porcelain')).toBe(status);
  });

  it('fixes an older commit, or all of the same person since then', async () => {
    const test = await TestRepo.create();
    const first = await commitAs(test, ME, 'a.txt', 'First');
    await commitAs(test, BOB, 'a.txt', '#2 Second');
    await commitAs(test, ME, 'a.txt', 'Third');
    const when = await dates(test, 3);
    expect(await test.plan(change(first))).toMatchObject({ plan: { commits: { total: 1 } } });
    await roundTrip(test, change(first));
    await test.performOk({ type: 'undo' });
    expect(await test.plan(change(first, true))).toMatchObject({ plan: { commits: { total: 2, items: [{ subject: 'Third' }, { subject: 'First' }] } } });
    await test.performOk(change(first, true));
    expect(await test.git('log', '--format=%s: %an', '-3')).toBe('Third: Zoë O’Neil\n#2 Second: Bob\nFirst: Zoë O’Neil');
    expect(await dates(test, 3)).toBe(when);
    expect(await test.read('a.txt')).toBe('Third\n');
  });

  it('takes names that a shell or Git could misread', async () => {
    const test = await TestRepo.create();
    const commit = await commitAs(test, ME, 'a.txt', 'First');
    await commitAs(test, BOB, 'b.txt', 'Second');
    for (const name of [`O'Neil "$(touch hacked)" \`touch hacked\` \\ & | %PATH%`, '李 小龙']) {
      const target = (await test.git('rev-parse', 'HEAD~1')) || commit;
      await test.performOk(change(target, false, name));
      expect(await test.git('log', '--format=%an', '-1', 'HEAD~1')).toBe(name);
    }
    expect(await test.read('hacked')).toBeNull();
  });

  it('keeps empty commits and the first commit of a project', async () => {
    const test = await TestRepo.create({ commit: false });
    const root = await commitAs(test, ME, 'a.txt', 'Root');
    await test.git('commit', '--quiet', '--allow-empty', `--author=${ME}`, '-m', 'Empty');
    await commitAs(test, ME, 'b.txt', 'Last');
    await test.performOk(change(root, true));
    expect(await test.git('log', '--format=%s: %ae')).toBe('Last: zoe@example.com\nEmpty: zoe@example.com\nRoot: zoe@example.com');
    const empty = await test.git('rev-parse', 'HEAD~1');
    await test.git('reset', '--quiet', '--hard', empty);
    await test.performOk(change(empty, false, 'Other'));
    expect(await test.git('log', '--format=%s: %an', '-1')).toBe('Empty: Other');
  });

  it('keeps messages as they are, even without one, and doesn’t run checks', async () => {
    const test = await TestRepo.create();
    await test.git('commit', '--quiet', '--allow-empty', '--allow-empty-message', `--author=${ME}`, '-m', '');
    const silent = await test.git('rev-parse', 'HEAD');
    const message = '# not a comment\n\nBody\n\n\n  indented';
    await test.git('commit', '--quiet', '--allow-empty', '--cleanup=verbatim', `--author=${ME}`, '-m', message);
    await test.write('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    await test.git('config', 'core.hooksPath', '.git/hooks');
    await test.performOk(change(silent, true));
    expect(await test.git('log', '--format=%an', '-2')).toBe('Zoë O’Neil\nZoë O’Neil');
    expect(await test.git('log', '--format=%s', '-1')).toBe('# not a comment');
    expect(await test.git('log', '--format=%B', '-1')).toContain('indented');
  });

  it('warns about pushed commits and other branches', async () => {
    const { local } = await TestRepo.withRemote();
    const commit = await commitAs(local, ME, 'a.txt', 'First');
    await commitAs(local, ME, 'a.txt', 'Second');
    await local.git('push', '--quiet');
    await local.git('branch', 'other');
    expect(await local.plan(change(commit))).toMatchObject({
      plan: { risk: 'caution', warnings: [expect.stringContaining('already on a remote'), '“other” keeps the old commits.'] },
    });
  });

  it('goes back when a file is in the way', async () => {
    const test = await TestRepo.create();
    const commit = await commitAs(test, ME, 'gone.txt', 'First');
    await test.git('rm', '--quiet', 'gone.txt');
    await test.git('commit', '--quiet', '-m', 'Remove it');
    const head = await commitAs(test, ME, 'a.txt', 'Last');
    await test.write('gone.txt', 'new and mine\n');
    const before = await test.fingerprint();
    const result = await test.perform(change(commit));
    expect(result).toMatchObject({ status: 'failed' });
    expect(await test.git('rev-parse', 'HEAD')).toBe(head);
    expect(await test.fingerprint()).toBe(before);
    expect((await test.service.state()).inProgress).toBeNull();
  });

  it('refuses what can’t work', async () => {
    const test = await TestRepo.create();
    const commit = await commitAs(test, ME, 'a.txt', 'First');
    await test.git('switch', '--quiet', '-c', 'side');
    const side = await commitAs(test, ME, 'side.txt', 'Side');
    await test.git('switch', '--quiet', 'main');
    const problem = async (request: ReturnType<typeof change>) => {
      const planned = await test.plan(request);
      return planned.ok ? null : planned.problem;
    };
    expect(await problem(change(side))).toBe('That commit isn’t part of the current branch.');
    expect(await problem(change('0'.repeat(40)))).toBe('That commit wasn’t found.');
    expect(await problem(change(commit, false, 'Work Me', 'me@work.example'))).toContain('already');
    expect(await problem(change(commit, false, ' '))).toBe('Enter a name.');
    expect(await problem(change(commit, false, '...'))).toBe('A name needs at least one letter.');
    expect(await problem(change(commit, false, 'A\nB'))).toContain('Names can’t');
    expect(await problem(change(commit, false, 'A', ''))).toBe('Enter an email address.');
    expect(await problem(change(commit, false, 'A', 'nope'))).toContain('email address');
    await test.git('merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
    expect(await problem(change(commit))).toContain('There’s a merge');
    // The merge itself is the latest commit, and Git can replace that.
    await test.performOk(change(await test.git('rev-parse', 'HEAD')));
    expect(await test.git('log', '--format=%an %p', '-1')).toMatch(/^Zoë O’Neil \w+ \w+$/);
    await commitAs(test, ME, 'b.txt', 'Last');
    await test.write('a.txt', 'edited\n');
    expect(await problem(change(await test.git('rev-parse', 'HEAD~1')))).toContain('There’s a merge');
    await commitAs(test, ME, 'c.txt', 'Very last');
    expect(await problem(change(await test.git('rev-parse', 'HEAD~1')))).toBe('You have changes that aren’t committed.');
  });
});
