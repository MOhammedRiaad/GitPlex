import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { OperationRequest, RebaseItem } from '../../src/shared/types';
import { versionAtLeast } from '../../src/core/git/parsers';
import { GitRunner } from '../../src/core/git/runner';
import { TestRepo } from '../helpers/testRepo';

const supported = versionAtLeast(await new GitRunner().version('.'), 2, 38);
let ids: string[];

/** Four commits on main after the first, with a branch at each of the first two. */
async function stack(): Promise<TestRepo> {
  const test = await TestRepo.create();
  ids = [await test.git('rev-parse', 'HEAD')];
  for (const name of ['one', 'two', 'three', 'four']) {
    ids.push(await test.commitFile(`${name}.txt`, `${name}\n`, name));
    if (name === 'one' || name === 'two') await test.git('branch', `part-${name}`);
  }
  return test;
}

const subjects = async (test: TestRepo, branch: string) => (await test.git('log', '--reverse', '--format=%s', branch)).split('\n').slice(1);
const inMain = async (test: TestRepo, branch: string) =>
  (await test.git('merge-base', branch, 'main')) === (await test.git('rev-parse', branch));

async function comesAlong(test: TestRepo, request: OperationRequest) {
  const before = await test.fingerprint();
  await test.performOk({ ...request, along: true } as OperationRequest);
  const after = await test.fingerprint();
  await test.performOk({ type: 'undo' });
  expect(await test.fingerprint()).toBe(before);
  await test.performOk({ type: 'redo' });
  expect(await test.fingerprint()).toBe(after);
}

describe.runIf(supported)('branches built on commits that change', () => {
  let test: TestRepo;
  const author = (): OperationRequest => ({ type: 'changeAuthor', commit: ids[1]!, name: 'New Name', email: 'new@example.com', newer: false });

  it('stay by default, with a warning, and get offered', async () => {
    test = await stack();
    const planned = await test.plan(author());
    expect(planned).toMatchObject({
      ok: true,
      plan: { stacked: ['part-one', 'part-two'], warnings: expect.arrayContaining(['“part-one” and “part-two” keep the old commits.']) },
    });
    await test.performOk(author());
    expect(await test.git('rev-parse', 'part-one')).toBe(ids[1]);
    expect(await inMain(test, 'part-two')).toBe(false);
  });

  it('come along when the author changes', async () => {
    test = await stack();
    const planned = await test.plan({ ...author(), along: true } as OperationRequest);
    expect(planned).toMatchObject({ ok: true, plan: { todo: expect.arrayContaining(['update-ref refs/heads/part-one']) } });
    expect(planned.ok && planned.plan.warnings.join()).not.toContain('keep');
    await comesAlong(test, author());
    for (const name of ['part-one', 'part-two']) expect(await inMain(test, name)).toBe(true);
    expect(await subjects(test, 'part-two')).toEqual(['one', 'two']);
    expect(await test.git('log', '-1', '--format=%an', 'part-one')).toBe('New Name');
  });

  it('come along when staged changes go into an older commit, and get them too', async () => {
    test = await stack();
    await test.write('one.txt', 'one, better\n');
    await test.git('add', '--all');
    await comesAlong(test, { type: 'addToCommit', commit: ids[1]! });
    expect(await test.git('show', 'part-one:one.txt')).toBe('one, better');
    expect(await inMain(test, 'part-two')).toBe(true);
  });

  it('come along when a commit is split, and have both halves', async () => {
    test = await TestRepo.create();
    await test.write('a', '1\n');
    await test.write('b', '1\n');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Both');
    await test.git('branch', 'part');
    const commit = await test.git('rev-parse', 'HEAD');
    await test.commitFile('c', '1\n', 'Later');
    await comesAlong(test, { type: 'splitCommit', commit, paths: ['a'], first: 'A', second: 'B' });
    expect(await subjects(test, 'part')).toEqual(['A', 'B']);
    expect(await inMain(test, 'part')).toBe(true);
  });

  it('come along onto another branch', async () => {
    test = await stack();
    await test.git('branch', 'base', ids[0]!);
    await test.git('switch', '--quiet', 'base');
    await test.commitFile('base.txt', 'base\n', 'base');
    await test.git('switch', '--quiet', 'main');
    const planned = await test.plan({ type: 'merge', source: 'base', strategy: 'rebase' });
    expect(planned).toMatchObject({ ok: true, plan: { stacked: ['part-one', 'part-two'], steps: [{ args: ['rebase', '--no-update-refs', 'base'] }] } });
    await comesAlong(test, { type: 'merge', source: 'base', strategy: 'rebase' });
    expect(await subjects(test, 'part-two')).toEqual(['base', 'one', 'two']);
    expect(await inMain(test, 'part-one')).toBe(true);
  });

  it('stay when that wasn’t chosen, even if Git is set to take them along', async () => {
    test = await stack();
    await test.git('config', 'rebase.updateRefs', 'true');
    await test.performOk(author());
    expect(await test.git('rev-parse', 'part-one')).toBe(ids[1]);
    await test.performOk({ type: 'undo' });
    await test.git('switch', '--quiet', '-c', 'base', ids[0]!);
    await test.commitFile('base.txt', 'base\n', 'base');
    await test.git('switch', '--quiet', 'main');
    await test.performOk({ type: 'merge', source: 'base', strategy: 'rebase' });
    expect(await test.git('rev-parse', 'part-one')).toBe(ids[1]);
  });

  it('find all of them, also far back', async () => {
    test = await TestRepo.create();
    const root = await test.git('rev-parse', 'HEAD');
    for (let i = 0; i < 25; i++) {
      await test.git('commit', '--quiet', '--allow-empty', '-m', `Number ${i}`);
      if (i === 1) await test.git('branch', 'early');
    }
    await test.git('switch', '--quiet', '-c', 'base', root);
    await test.commitFile('base.txt', 'base\n', 'base');
    await test.git('switch', '--quiet', 'main');
    expect(await test.plan({ type: 'merge', source: 'base', strategy: 'rebase' })).toMatchObject({ ok: true, plan: { stacked: ['early'] } });
  });

  it('on a commit that a newer one is combined with come along, and have both', async () => {
    test = await stack();
    const items: RebaseItem[] = ids.slice(1).map((commit, index) => ({ action: index === 1 ? 'fixup' : 'pick', commit }));
    await comesAlong(test, { type: 'rebase', base: ids[0]!, items });
    expect(await test.git('show', 'part-one:two.txt')).toBe('two');
    for (const name of ['part-one', 'part-two']) expect(await inMain(test, name)).toBe(true);
  });

  it('that are open in another folder stay, and so do tags', async () => {
    test = await stack();
    await test.git('worktree', 'add', '--quiet', `${test.root}-other`, 'part-one');
    await test.git('tag', 'v1', ids[2]!);
    const planned = await test.plan({ ...author(), along: true } as OperationRequest);
    expect(planned).toMatchObject({ ok: true, plan: { stacked: ['part-two'], warnings: expect.arrayContaining(['“part-one” and “v1” keep the old commits.']) } });
    await comesAlong(test, author());
    expect(await test.git('rev-parse', 'part-one')).toBe(ids[1]);
    expect(await inMain(test, 'part-two')).toBe(true);
  });

  it('come along after a conflict was settled', async () => {
    test = await stack();
    await test.commitFile('one.txt', 'one\nmore\n', 'more');
    await test.git('branch', 'part-more');
    const more = await test.git('rev-parse', 'HEAD');
    const before = await test.fingerprint();
    const items: RebaseItem[] = [...[ids[2]!, ids[3]!, ids[4]!, more].map((commit) => ({ action: 'pick' as const, commit })), { action: 'pick', commit: ids[1]! }];
    expect(await test.perform({ type: 'rebase', base: ids[0]!, items, along: true })).toMatchObject({ status: 'conflicts' });
    await test.write('one.txt', 'one\nmore\n');
    await test.git('add', '--all');
    for (let left = 3; left > 0 && (await test.service.state()).inProgress; left--) {
      const { conflicted } = await test.service.state();
      if (conflicted.length > 0) {
        await test.write('one.txt', `settled ${left}\n`);
        await test.git('add', '--all');
      }
      await test.perform({ type: 'continue' });
    }
    expect((await test.service.state()).inProgress).toBeNull();
    for (const name of ['part-one', 'part-two', 'part-more']) expect(await inMain(test, name)).toBe(true);
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(before);
  });

  it('stay where they were when the rebase is aborted', async () => {
    test = await stack();
    const more = await test.commitFile('one.txt', 'one\nmore\n', 'more');
    const before = await test.fingerprint();
    const items: RebaseItem[] = [more, ...ids.slice(1)].map((commit) => ({ action: 'pick', commit }));
    expect(await test.perform({ type: 'rebase', base: ids[0]!, items, along: true })).toMatchObject({ status: 'conflicts' });
    await test.performOk({ type: 'abort' });
    expect(await test.fingerprint()).toBe(before);
  });
});

describe.runIf(!supported)('branches built on commits that change, with an older Git', () => {
  it('stay, and don’t get offered', async () => {
    const test = await stack();
    const request: OperationRequest = { type: 'changeAuthor', commit: ids[1]!, name: 'New Name', email: 'new@example.com', newer: false, along: true };
    expect(await test.plan(request)).toMatchObject({ ok: true, plan: { stacked: [], warnings: expect.arrayContaining(['“part-one” and “part-two” keep the old commits.']) } });
    await test.performOk(request);
    expect(await test.git('rev-parse', 'part-one')).toBe(ids[1]);
  });
});

const runs = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 5);

describe.runIf(supported)('with any instructions', () => {
  it('each branch keeps exactly what’s left of its commits', { timeout: runs * 60_000 }, async () => {
    const action = fc.constantFrom('pick', 'drop', 'squash', 'fixup', 'reword');
    await fc.assert(
      fc.asyncProperty(fc.array(action, { minLength: 2, maxLength: 6 }), fc.array(fc.nat(5), { minLength: 1, maxLength: 3 }), async (chosen, positions) => {
        const test = await TestRepo.create();
        const base = await test.git('rev-parse', 'HEAD');
        const commits: string[] = [];
        for (const index of chosen.keys()) commits.push(await test.commitFile(`${index}.txt`, `${index}\n`, `${index}`));
        const branches = new Map(positions.map((position) => [`at-${position % commits.length}`, position % commits.length]));
        for (const [name, position] of branches) await test.git('branch', name, commits[position]!);
        const before = await test.fingerprint();

        // A combined commit needs one before it.
        const first = chosen.findIndex((name) => name !== 'drop');
        const actions = chosen.map((name, index) => (index === first && (name === 'squash' || name === 'fixup') ? 'pick' : name));
        const items = actions.map((name, index): RebaseItem => ({ action: name, commit: commits[index]!, ...(name === 'reword' || name === 'squash' ? { message: `new ${index}` } : {}) }));
        const request: OperationRequest = { type: 'rebase', base, items, along: true };
        if (!(await test.plan(request)).ok) return;
        await test.performOk(request);

        for (const [name, position] of branches) {
          // Files show which commits it has. Those combined with its last one came along too.
          let last = actions.findLastIndex((word, index) => index <= position && word !== 'drop');
          for (let next = last + 1; last !== -1 && next < actions.length; next++) {
            if (actions[next] === 'squash' || actions[next] === 'fixup') last = next;
            else if (actions[next] !== 'drop') break;
          }
          const expected = actions.flatMap((word, index) => (index <= last && word !== 'drop' ? [`${index}.txt`] : []));
          expect((await test.git('ls-tree', '--name-only', name)).split('\n'), `${name} ${actions.join()}`).toEqual([...expected, 'README.md']);
          expect(await inMain(test, name)).toBe(true);
        }
        await test.performOk({ type: 'undo' });
        expect(await test.fingerprint()).toBe(before);
      }),
      { numRuns: runs },
    );
  });
});
