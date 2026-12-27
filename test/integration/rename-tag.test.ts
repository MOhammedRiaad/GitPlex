import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renamedTag } from '../../src/core/operations/planTags';
import type { OperationRequest } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

const rename = (tag: string, to: string, onRemote?: boolean): OperationRequest => ({
  type: 'renameTag',
  tag,
  to,
  ...(onRemote === undefined ? {} : { onRemote }),
});
const tags = (test: TestRepo) => test.git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags');
const names = async (test: TestRepo) => (await test.git('tag', '--list')).split('\n').filter(Boolean);
const oid = (test: TestRepo, revision: string) => test.git('rev-parse', revision);
const object = async (test: TestRepo, tag: string) => (await test.repo.readBuffer(['cat-file', 'tag', `refs/tags/${tag}`])).toString('utf8');
const problem = async (test: TestRepo, request: OperationRequest) => {
  const planned = await test.plan(request);
  return planned.ok ? null : planned.problem;
};
/** Renames, undoes and redoes, checking the tags and everything else at each step. */
async function there(test: TestRepo, request: OperationRequest) {
  const [before, rest] = [await tags(test), await test.git('status', '--porcelain')];
  const done = await test.performOk(request);
  expect(done.undoable).toBe(true);
  const after = await tags(test);
  expect(after).not.toBe(before);
  await test.performOk({ type: 'undo' });
  expect(await tags(test)).toBe(before);
  await test.performOk({ type: 'redo' });
  expect(await tags(test)).toBe(after);
  expect(await test.git('status', '--porcelain')).toBe(rest);
}

/** Writes a tag object from its exact text. */
async function writeTag(test: TestRepo, name: string, text: string, ...options: string[]) {
  const written = await test.runner.run(test.root, ['hash-object', '-t', 'tag', '-w', '--stdin', ...options], { stdin: text });
  await test.git('update-ref', `refs/tags/${name}`, written.stdout.trim());
}

describe('renaming a tag', () => {
  it.each(['v2', 'ünï-“x”', 'release/2.0'])('moves a plain tag to %s', async (to) => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    const commit = await oid(test, 'v1');
    await there(test, rename('v1', to));
    expect(await names(test)).toEqual([to]);
    expect(await oid(test, `refs/tags/${to}`)).toBe(commit);
  });

  it('keeps the message, name and date of a tag, and changes only the name line', async () => {
    const test = await TestRepo.create();
    await test.git('tag', '-a', 'v1', '-m', 'Ünï first\n\ntag v1 is mentioned here\n#12');
    const before = await object(test, 'v1');
    const planned = await test.plan(rename('v1', 'v1.0 “final”'.replaceAll(' ', '-')));
    expect(planned.ok && planned.plan.steps.map((step) => step.args[0])).toEqual(['hash-object', 'update-ref', 'update-ref']);
    await there(test, rename('v1', 'v1.0-“final”'));
    expect(await object(test, 'v1.0-“final”')).toBe(before.replace('tag v1\n', 'tag v1.0-“final”\n'));
    expect(await test.git('cat-file', '-t', 'refs/tags/v1.0-“final”')).toBe('tag');
  });

  it('can be undone after Git cleaned up', async () => {
    const test = await TestRepo.create();
    await test.git('tag', '-a', 'v1', '-m', 'keep');
    const old = await oid(test, 'v1');
    await test.performOk(rename('v1', 'v2'));
    await test.git('reflog', 'expire', '--expire=now', '--all');
    await test.git('gc', '--quiet', '--prune=now');
    await test.performOk({ type: 'undo' });
    expect(await oid(test, 'v1')).toBe(old);
  });

  it('works when only upper and lower case change, or the slash does', async () => {
    const test = await TestRepo.create();
    await test.git('tag', '-a', 'v1', '-m', 'x');
    await there(test, rename('v1', 'V1'));
    expect(await names(test)).toEqual(['V1']);
    await there(test, rename('V1', 'V1/final'));
    await there(test, rename('V1/final', 'v1'));
    expect(await names(test)).toEqual(['v1']);
  });

  it('works for tags of tags, folders and files, and tags without a person', async () => {
    const test = await TestRepo.create();
    await test.git('tag', '-a', 'inner', '-m', 'in');
    await test.git('tag', '-a', 'outer', '-m', 'out', 'refs/tags/inner');
    await test.git('tag', '-a', 'folder', '-m', 'tree', await oid(test, 'HEAD^{tree}'));
    await test.git('tag', 'file', await oid(test, 'HEAD:README.md'));
    const commit = await oid(test, 'HEAD');
    await writeTag(test, 'old', `object ${commit}\ntype commit\ntag old\n\nno tagger\n`, '--literally');
    for (const name of ['outer', 'folder', 'file', 'old']) await there(test, rename(name, `${name}-2`));
    expect(await oid(test, 'refs/tags/outer-2^{}')).toBe(commit);
    expect(await object(test, 'old-2')).toBe(`object ${commit}\ntype commit\ntag old-2\n\nno tagger\n`);
  });

  it('removes a signature, and says so first', async () => {
    const test = await TestRepo.create();
    const commit = await oid(test, 'HEAD');
    const unsigned = `object ${commit}\ntype commit\ntag v1\ntagger Ada <ada@example.com> 1700000000 +0000\n\nSigned release\n`;
    await writeTag(test, 'v1', `${unsigned}-----BEGIN PGP SIGNATURE-----\n\nabc\n-----END PGP SIGNATURE-----\n`);
    const planned = await test.plan(rename('v1', 'v2'));
    expect(planned.ok && planned.plan.warnings.join(' ')).toContain('won’t be signed');
    await there(test, rename('v1', 'v2'));
    expect(await object(test, 'v2')).toBe(unsigned.replace('tag v1', 'tag v2'));
  });

  it('refuses names that are taken or not allowed, and tags that are gone', async () => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    await test.git('tag', 'other');
    expect(await problem(test, rename('v1', 'v1'))).toBe('Choose another name.');
    expect(await problem(test, rename('v1', 'OTHER'))).toContain('differs only in upper and lower case');
    expect(await problem(test, rename('v1', 'other/x'))).toContain('clashes');
    for (const bad of ['', '-x', 'a b', 'a..b', 'HEAD']) expect(await problem(test, rename('v1', bad)), bad).not.toBeNull();
    for (const gone of ['nothing', 'v1~1', '-d']) expect(await problem(test, rename(gone, 'v9')), gone).not.toBeNull();
    const empty = await TestRepo.create({ commit: false });
    expect(await problem(empty, rename('v1', 'v2'))).toBe('There’s no tag named “v1”.');
  });

  it('works on a detached HEAD', async () => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    await test.git('switch', '--quiet', '--detach');
    await there(test, rename('v1', 'v2'));
  });

  it('never loses a tag that moved in between', async () => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    const planned = await test.plan(rename('v1', 'v2'));
    const moved = await test.commitFile('a', 'a\n');
    await test.git('tag', '--force', 'v1');
    const result = planned.ok && (await test.service.execute(rename('v1', 'v2'), planned.plan.fingerprint));
    expect(result && result.status).toBe('changed');
    expect(await names(test)).toEqual(['v1']);
    expect(await oid(test, 'v1')).toBe(moved);
  });

  it('leaves one name when the second step fails', async () => {
    const test = await TestRepo.create();
    await test.git('tag', 'v1');
    const before = await tags(test);
    // Someone else holds the lock on the new name, or on the old one.
    for (const lock of ['v2', 'v1']) {
      await test.write(`.git/refs/tags/${lock}.lock`, '');
      const result = await test.perform(rename('v1', 'v2'));
      expect(result.status, lock).toBe('failed');
      expect(await tags(test), lock).toBe(before);
      await test.remove(`.git/refs/tags/${lock}.lock`);
    }
  });
});

describe('renaming a tag that’s on a remote', () => {
  const onRemote = (remote: TestRepo) => remote.git('for-each-ref', '--format=%(refname:short)', 'refs/tags');
  async function pushed() {
    const { local, remote } = await TestRepo.withRemote();
    await local.git('tag', '-a', 'v1', '-m', 'first');
    await local.git('push', '--quiet', 'origin', 'refs/tags/v1');
    return { local, remote };
  }

  it('renames it there too when asked, and undo brings back the name here only', async () => {
    const { local, remote } = await pushed();
    const planned = await local.plan(rename('v1', 'v2', true));
    expect(planned.ok && planned.plan.undo.note).toContain('keeps the new name');
    await local.performOk(rename('v1', 'v2', true));
    expect(await onRemote(remote)).toBe('v2');
    expect(await oid(remote, 'refs/tags/v2')).toBe(await oid(local, 'refs/tags/v2'));
    await local.performOk({ type: 'undo' });
    expect(await names(local)).toEqual(['v1']);
    expect(await onRemote(remote)).toBe('v2');
  });

  it('leaves the remote alone when not asked, and says the old name stays there', async () => {
    const { local, remote } = await pushed();
    const planned = await local.plan(rename('v1', 'v2', false));
    expect(planned.ok && planned.plan.warnings.join(' ')).toContain('the old name stays there');
    await local.performOk(rename('v1', 'v2', false));
    expect(await onRemote(remote)).toBe('v1');
  });

  it.each(['moved', 'missing', 'taken'])('changes nothing anywhere when the tag is %s there', async (how) => {
    const { local, remote } = await pushed();
    if (how === 'moved') await remote.git('update-ref', 'refs/tags/v1', await oid(remote, 'main'));
    if (how === 'missing') await remote.git('update-ref', '-d', 'refs/tags/v1');
    if (how === 'taken') await remote.git('update-ref', 'refs/tags/v2', await oid(remote, 'main'));
    const [here, there] = [await tags(local), await tags(remote)];
    const result = await local.perform(rename('v1', 'v2', true));
    expect(result).toMatchObject({ status: 'failed', message: expect.stringContaining('nothing changed') });
    expect(await tags(local)).toBe(here);
    expect(await tags(remote)).toBe(there);
  });

  it('says when a check stopped the push', async () => {
    const { local, remote } = await pushed();
    await local.write('.git/hooks/pre-push', '#!/bin/sh\necho "not today"\nexit 1\n');
    await chmod(join(local.root, '.git/hooks/pre-push'), 0o755);
    const result = await local.perform(rename('v1', 'v2', true));
    expect(result).toMatchObject({ status: 'failed', message: 'A check in this project stopped the push.' });
    expect(await names(local)).toEqual(['v1']);
    expect(await onRemote(remote)).toBe('v1');
  });

  it('refuses without a remote, or with names that a remote may not hold at once', async () => {
    const { local } = await pushed();
    expect(await problem(local, rename('v1', 'V1', true))).toContain('at once');
    const alone = await TestRepo.create();
    await alone.git('tag', 'v1');
    expect(await problem(alone, rename('v1', 'v2', true))).not.toBeNull();
  });
});

describe('writing a tag again', () => {
  it('keeps bytes that aren’t UTF-8', () => {
    const text = Buffer.from('object a\ntype commit\ntag old\ntagger A <a@example.com> 1 +0000\n\ncaf\xe9\r\n', 'latin1');
    expect(renamedTag(text, 'ü').object).toEqual(
      Buffer.concat([Buffer.from('object a\ntype commit\ntag ü\n'), text.subarray(text.indexOf('tagger'))]),
    );
  });
});
