import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { captureMoment } from '../../src/core/undo/moment';
import { RESTORE_REF_PREFIX, RestorePointStore } from '../../src/core/undo/restorePoints';
import { dirty } from '../helpers/roundTrip';
import { MAX_FILE_SIZE, TestRepo } from '../helpers/testRepo';

describe('restore points', () => {
  it('leave out large untracked files and say so', async () => {
    const test = await TestRepo.create();
    await test.write('big.bin', Buffer.alloc(MAX_FILE_SIZE + 1));
    await test.write('small.txt', 's');
    const planned = await test.plan({ type: 'discard', paths: ['big.bin', 'small.txt'] });
    expect(planned.ok && planned.plan.warnings[0]).toContain('big.bin');
    await test.performOk({ type: 'discard', paths: ['big.bin', 'small.txt'] });
    await test.performOk({ type: 'undo' });
    expect(await test.read('small.txt')).toBe('s');
    expect(await test.read('big.bin')).toBeNull();
  });

  it('name the action that undo and redo are about', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await test.performOk({ type: 'commit', message: 'Cart totals', amend: false, all: true });
    const undo = await test.plan({ type: 'undo' });
    expect(undo.ok && undo.plan.summary).toBe('Reverses this: Commit “Cart totals”');
    await test.performOk({ type: 'undo' });
    const redo = await test.plan({ type: 'redo' });
    expect(redo.ok && redo.plan.summary).toBe('Does this again: Commit “Cart totals”');
  });

  it('never change the index, the files or the hooks', async () => {
    const test = await TestRepo.create();
    await dirty(test);
    await test.write('.git/hooks/reference-transaction', '#!/bin/sh\necho ran >> hook-ran.txt\n');
    const before = await test.fingerprint();
    await test.service.points.save({
      kind: 'snapshot',
      label: 'x',
      before: await captureMoment(test.repo, 1e6),
      after: await captureMoment(test.repo, 1e6),
    });
    expect(await test.fingerprint()).toBe(before);
    expect(await test.read('hook-ran.txt')).toBeNull();
  });

  it('are never pushed', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.performOk({ type: 'createBranch', name: 'x', checkout: false });
    await local.git('push', '--quiet', '--all');
    await local.git('push', '--quiet', '--tags');
    expect(await remote.git('for-each-ref', '--format=%(refname)')).not.toContain('gitplex');
  });

  it('are only used when they make sense', async () => {
    const test = await TestRepo.create();
    await test.write('a.txt', 'a\n');
    await test.performOk({ type: 'commit', message: 'Add a', amend: false, all: true });
    const store = new RestorePointStore(test.repo);
    const [point] = await store.list();
    const ref = `refs/worktree/gitplex/${point!.id}`;
    const { id: _id, commit: _commit, ...good } = point!;
    const list = async (metadata: unknown) => {
      const tree = await test.git('rev-parse', 'HEAD^{tree}');
      await test.git('update-ref', ref, await test.git('commit-tree', tree, '-m', JSON.stringify(metadata)));
      return store.list();
    };
    expect(await list(good)).toHaveLength(1);
    const change = good.refs[0]!;
    for (const bad of [
      null,
      { ...good, version: 2 },
      { ...good, kind: 'other' },
      { ...good, label: 5 },
      { ...good, before: null },
      { ...good, after: { ...good.after, headRef: 'refs/remotes/x' } },
      { ...good, trees: null },
      { ...good, trees: { ...good.trees, beforeWorktree: '--all' } },
      { ...good, trees: { ...good.trees, beforeIndex: 'HEAD' } },
      { ...good, refs: {} },
      { ...good, refs: [{ ...change, ref: 'refs/gitplex/x' }] },
      { ...good, refs: [{ ...change, after: 'main' }] },
      { ...good, stashes: { before: [], after: [{ oid: 'x', message: '' }] } },
      { ...good, bisect: { before: null, after: { files: { '../config': 'x' }, refs: {} } } },
      { ...good, bisect: { before: null, after: { files: {}, refs: { 'refs/heads/main': change.after } } } },
      { ...good, bisect: { before: null, after: { files: null } } },
      { ...good, bisect: { before: null, after: 'x' } },
    ]) {
      expect(await list(bad), JSON.stringify(bad)).toEqual([]);
    }
  });

  it('belong to one worktree', async () => {
    const test = await TestRepo.create();
    await test.performOk({ type: 'createBranch', name: 'x', checkout: false });
    const path = join(test.root, '..', 'second');
    await test.git('worktree', 'add', '--quiet', path, 'x');
    const { stdout } = await test.runner.run(path, ['for-each-ref', RESTORE_REF_PREFIX]);
    expect(stdout).toBe('');
  });

  it('keep only the newest fifty', async () => {
    const test = await TestRepo.create();
    const moment = await captureMoment(test.repo, 1e6);
    await test.service.points.save({ kind: 'operation', label: 'oldest', before: moment, after: moment });
    const [first] = await test.service.points.list();
    const refs = Array.from({ length: 50 }, (_, i) => `create ${RESTORE_REF_PREFIX}${String(Number(first!.id) + i + 1).padStart(15, '0')} ${first!.commit}\n`);
    await test.runner.run(test.root, ['update-ref', '--stdin'], { stdin: refs.join('') });
    await test.service.points.save({ kind: 'operation', label: 'newest', before: moment, after: moment });
    const points = await test.service.points.list();
    expect(points).toHaveLength(50);
    expect(points.at(-1)?.label).toBe('newest');
  });

  // Windows can’t start a program with this many commit IDs as arguments.
  it('cover actions that change hundreds of branches', { timeout: 120_000 }, async () => {
    const test = await TestRepo.create();
    const by = 'committer T <t@example.com> 1700000000 +0000\n';
    const file = (name: string, text: string) => `M 100644 inline ${name}\ndata ${text.length}\n${text}\n`;
    const first = `commit refs/heads/b0\nmark :1\n${by}data 5\nFirst\n${file('secret', 'x')}${file('app', 'x')}`;
    const others = Array.from({ length: 400 }, (_, index) => `commit refs/heads/b${index}\n${by}data 4\nNext\nfrom :1\n${file('app', String(index))}`);
    await test.runner.run(test.root, ['fast-import', '--quiet'], { stdin: [first, ...others].join('\n') });
    const start = await test.fingerprint();
    const result = await test.performOk({ type: 'removeFromHistory', path: 'secret', ignore: false });
    expect(result).toMatchObject({ undoable: true, message: 'Removed secret from 401 commits.' });
    await test.git('fsck', '--strict');
    await test.performOk({ type: 'undo' });
    expect(await test.fingerprint()).toBe(start);
    await test.performOk({ type: 'redo' });
    expect(await test.git('log', '--branches', '--format=%h', '--', 'secret')).toBe('');
  });

  it('aren’t created when nothing changed', async () => {
    const { local } = await TestRepo.withRemote();
    const result = await local.performOk({ type: 'pull', strategy: 'merge' });
    expect(result.undoable).toBe(false);
    expect((await local.service.state()).undo).toBeNull();
  });
});
