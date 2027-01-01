import { describe, expect, it } from 'vitest';
import { readEditableCommits } from '../../src/core/git/editableCommits';
import type { OperationRequest, RebaseItem } from '../../src/shared/types';
import { dirty, roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

type Rebase = Extract<OperationRequest, { type: 'rebase' }>;

const subjects = async (test: TestRepo) => (await test.git('log', '--format=%s', '--reverse')).split('\n');

/** One, Two and Three on top of what’s there, each with its own file. */
async function three(test: TestRepo) {
  for (const name of ['One', 'Two', 'Three']) await test.commitFile(`${name}.txt`, `${name}\n`, name);
}

/** The request that the dialog sends for 1 3 2. */
async function swapTop(test: TestRepo, count = 3): Promise<Rebase> {
  const commits = (await readEditableCommits(test.repo)).commits.slice(0, count);
  const items: RebaseItem[] = commits.map((commit) => ({ commit: commit.oid, action: 'pick' as const })).reverse();
  items.push(...items.splice(-2, 1));
  return { type: 'rebase', base: commits.at(-1)!.parents[0] ?? null, items };
}

/** The user’s changes, in words Git can compare: what’s staged, what isn’t, and new files. */
const changes = async (test: TestRepo) => [
  await test.git('diff', '--cached'),
  await test.git('diff'),
  await test.git('status', '--porcelain', '--untracked-files=all'),
  await test.read('folder/untracked.txt'),
];

describe('turning 1 2 3 into 1 3 2', () => {
  it('works on main without a remote, and can be undone', async () => {
    const test = await TestRepo.create();
    await three(test);
    await roundTrip(test, await swapTop(test));
    expect(await subjects(test)).toEqual(['Initial commit', 'One', 'Three', 'Two']);
  });

  it('works on main with a remote, and warns that it was pushed', async () => {
    const { local } = await TestRepo.withRemote();
    await three(local);
    await local.git('push', '--quiet');
    const request = await swapTop(local);
    expect(await local.plan(request)).toMatchObject({ ok: true, plan: { risk: 'caution', warnings: [expect.stringContaining('already on a remote')] } });
    await roundTrip(local, request);
    expect(await subjects(local)).toEqual(['Initial commit', 'One', 'Three', 'Two']);
  });

  it('leaves the IDs of unchanged commits alone, down to the first one', async () => {
    const test = await TestRepo.create();
    await three(test);
    const before = [await test.git('rev-parse', 'HEAD~3'), await test.git('rev-parse', 'HEAD~2')];
    const request = await swapTop(test, 4);
    expect(request.base).toBeNull();
    await test.performOk(request);
    expect([await test.git('rev-parse', 'HEAD~3'), await test.git('rev-parse', 'HEAD~2')]).toEqual(before);
    expect(await subjects(test)).toEqual(['Initial commit', 'One', 'Three', 'Two']);
  });

  it.each([1, 2, 3])('can remove the latest %i, where Git has nothing else to do', async (count) => {
    const test = await TestRepo.create();
    await three(test);
    const request = await swapTop(test, 4);
    const inOrder = (await readEditableCommits(test.repo)).commits.map((commit) => commit.oid).reverse();
    const kept = inOrder.slice(0, -count);
    await roundTrip(test, { ...request, items: inOrder.map((commit, index) => ({ commit, action: index < kept.length ? 'pick' : 'drop' })) });
    expect((await test.git('rev-list', '--reverse', 'HEAD')).split('\n')).toEqual(kept);
  });

  it('doesn’t mind an ignored file that only unchanged commits have', async () => {
    const test = await TestRepo.create();
    await test.commitFile('secret.env', 'old\n');
    await test.git('rm', '--quiet', 'secret.env');
    await test.commitFile('.gitignore', 'secret.env\n');
    await test.write('secret.env', 'mine\n');
    await three(test);
    const request = await swapTop(test, 6);
    expect(request.base).toBeNull();
    // Changing the commit that has the file would go through it.
    const reword: Rebase = { ...request, items: request.items.map((item, index) => (index === 1 ? { ...item, action: 'reword', message: 'Other' } : item)) };
    expect(await test.plan(reword)).toMatchObject({ ok: false, problem: expect.stringContaining('older commits have that file') });
    await roundTrip(test, request);
    expect(await test.read('secret.env')).toBe('mine\n');
  });

  it('takes staged, unstaged and new files along, and undo puts them back as they were', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    // Half staged changes to a tracked file, beside the new ones.
    await test.write('tracked.txt', 'staged line\n');
    await test.git('add', 'tracked.txt');
    await test.write('tracked.txt', 'staged line\nunstaged line\n');
    // Only commit what the three commits are about.
    for (const name of ['One', 'Two', 'Three']) {
      await test.write(`${name}.txt`, `${name}\n`);
      await test.git('add', `${name}.txt`);
      await test.git('commit', '--quiet', '-m', name, '--', `${name}.txt`);
    }
    const before = await changes(test);
    const request = await swapTop(test);
    const planned = await test.plan(request);
    expect(planned).toMatchObject({ ok: true, plan: { risk: 'caution' } });
    if (!planned.ok) return;
    expect(planned.plan.steps.map((step) => step.args[0])).toEqual(['stash', 'rebase', 'stash']);
    expect(planned.plan.warnings).toContain('You have uncommitted changes. GitPlex puts them aside first, and brings them back at the end.');
    await roundTrip(test, request);
    expect(await subjects(test)).toEqual(['Initial commit', 'Change tracked.txt', 'One', 'Three', 'Two']);
    expect(await changes(test)).toEqual(before);
    expect(await test.git('stash', 'list')).toBe('');
  });

  it('refuses to stop at a commit with changes, or to start with nothing to do, and puts nothing aside', async () => {
    const test = await TestRepo.create();
    await three(test);
    await test.write('One.txt', 'edited\n');
    const request = await swapTop(test);
    const before = await test.fingerprint();
    const stop: Rebase = { ...request, items: request.items.map((item, index) => (index === 0 ? { ...item, action: 'edit' } : item)) };
    expect(await test.plan(stop)).toEqual({
      ok: false,
      problem: 'You have changes that aren’t committed.',
      suggestion: 'Commit or stash them first. They’d get mixed up with the commit you stop at.',
    });
    const nothing: Rebase = { ...request, items: [request.items[0]!, request.items[2]!, request.items[1]!] };
    expect(await test.plan(nothing)).toMatchObject({ ok: false, problem: 'Nothing to change yet.' });
    expect(await test.fingerprint()).toBe(before);
    expect(await test.git('stash', 'list')).toBe('');
  });

  it('takes a stacked branch along, with changes', async () => {
    const test = await TestRepo.create();
    if (!test.repo.supports(2, 38)) return;
    await three(test);
    await test.git('branch', 'part', 'HEAD~1');
    await test.write('One.txt', 'edited\n');
    await roundTrip(test, { ...(await swapTop(test)), along: true });
    expect(await test.git('log', '--format=%s', '-1', 'part')).toBe('Two');
    expect(await test.read('One.txt')).toBe('edited\n');
  });
});

describe('changing only a message', () => {
  it('does nothing when it’s the one the commit has, and takes any real change', async () => {
    const test = await TestRepo.create();
    await three(test);
    const body = 'Größe ändern\n\n# Not a comment\n\nWhy it’s needed.';
    await test.write('body.txt', 'x');
    await test.git('add', 'body.txt');
    await test.git('commit', '--quiet', '--cleanup=verbatim', '-m', body);
    const [head, parent] = (await test.git('rev-parse', 'HEAD', 'HEAD~1')).split('\n') as [string, string];
    const reword = (message: string): Rebase => ({ type: 'rebase', base: parent, items: [{ commit: head, action: 'reword', message }] });
    for (const same of [body, `${body}\n`]) expect(await test.plan(reword(same))).toMatchObject({ ok: false, problem: 'Nothing to change yet.' });
    expect(await test.plan(reword(body.replace('Why', 'why')))).toMatchObject({ ok: true });
    await roundTrip(test, reword('Shorter'));
    expect(await subjects(test)).toEqual(['Initial commit', 'One', 'Two', 'Three', 'Shorter']);
  });
});

describe('a conflict on the way', () => {
  /** Two and Three change the same line, so swapping them conflicts. */
  async function conflicting() {
    const test = await TestRepo.create();
    await test.commitFile('shared.txt', 'one\n', 'One');
    await test.commitFile('shared.txt', 'two\n', 'Two');
    await test.commitFile('shared.txt', 'three\n', 'Three');
    await test.commitFile('mine.txt', 'mine\n', 'Mine');
    await test.commitFile('other.txt', 'other\n', 'Other');
    await test.write('mine.txt', 'staged\n');
    await test.git('add', 'mine.txt');
    await test.write('mine.txt', 'staged\nunstaged\n');
    await test.write('new.txt', 'new\n');
    // Newest first: Other, Mine, Three, Two, One and the first commit.
    const [other, mine, three, two, one] = (await readEditableCommits(test.repo)).commits.map((commit) => commit.oid);
    const request: Rebase = { type: 'rebase', base: one!, items: [three!, two!, mine!, other!].map((commit) => ({ commit, action: 'pick' as const })) };
    const before = await test.fingerprint();
    const result = await test.perform(request);
    expect(result).toMatchObject({ status: 'conflicts', message: expect.stringContaining('come back when you finish or abort') });
    // Put aside for now.
    expect(await test.git('stash', 'list')).toContain('Put aside for');
    expect(await test.read('new.txt')).toBe('new\n');
    expect(await test.service.state()).toMatchObject({ inProgress: 'rebase', aside: true });
    return { test, before };
  }

  const back = async (test: TestRepo) => {
    expect(await test.git('show', ':mine.txt')).toBe('staged');
    expect(await test.read('mine.txt')).toBe('staged\nunstaged\n');
    expect(await test.read('new.txt')).toBe('new\n');
    expect(await test.git('stash', 'list')).toBe('');
  };

  it('brings the changes back after continuing, and undo takes the whole thing back', async () => {
    const { test, before } = await conflicting();
    for (let turn = 0; (await test.service.state()).inProgress; turn++) {
      expect(turn).toBeLessThan(5);
      await test.write('shared.txt', `settled ${turn}\n`);
      await test.performOk({ type: 'stage', paths: ['shared.txt'] });
      await test.perform({ type: 'continue' });
    }
    await back(test);
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await back(test);
  });

  it('brings the changes back after aborting', async () => {
    const { test, before } = await conflicting();
    await test.performOk({ type: 'abort' });
    expect(await test.fingerprint()).toBe(before);
    await back(test);
  });

  it('brings the changes back when undone while it waits', async () => {
    const { test, before } = await conflicting();
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
    await back(test);
  });
});
