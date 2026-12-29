import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testConnection } from '../../src/core/git/connection';
import { TestRepo } from '../helpers/testRepo';

/** A server that only knows how to say no. The first part of the path is what it answers. */
const server = createServer((request, response) => {
  const code = Number(request.url!.split('/')[1]);
  response.writeHead(code, code === 401 ? { 'WWW-Authenticate': 'Basic realm="x"' } : {}).end();
});
let base = '';
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

async function connectedTo(url: string): Promise<TestRepo> {
  const test = await TestRepo.create();
  await test.git('remote', 'add', 'origin', url);
  // Nobody should see a window from a test.
  await test.git('config', 'credential.helper', '');
  return test;
}

describe('testing a connection', () => {
  it('that works, without changing anything on either side', async () => {
    const { local, remote } = await TestRepo.withRemote();
    await local.git('config', 'push.followTags', 'true');
    await local.commitFile('new.txt', 'new\n');
    // A check that would stop every push doesn’t belong to the connection.
    await local.write('.git/hooks/pre-push', '#!/bin/sh\nexit 1\n');
    await chmod(join(local.root, '.git/hooks/pre-push'), 0o755);
    const [mine, theirs] = [await local.fingerprint(), await remote.git('for-each-ref')];
    expect(await testConnection(local.repo, 'origin')).toEqual({ reads: true, pushes: true, problem: null, advice: [], details: '' });
    expect(await local.fingerprint()).toBe(mine);
    expect(await remote.git('for-each-ref')).toBe(theirs);
  });

  it('before the first commit', async () => {
    const remote = await TestRepo.create({ bare: true });
    const test = await TestRepo.create({ commit: false });
    await test.git('remote', 'add', 'origin', remote.root);
    expect(await testConnection(test.repo, 'origin')).toMatchObject({ reads: true, pushes: null, problem: null });
  });

  it('that only works in one direction', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('remote', 'set-url', '--push', 'origin', `${local.root}-gone`);
    expect(await testConnection(local.repo, 'origin')).toMatchObject({ reads: true, pushes: false, problem: 'There’s no Git repository in that folder.' });
  });

  it.each([
    [401, 'You’re not signed in to 127.0.0.1, or the saved sign-in is out of date.'],
    [403, '127.0.0.1 knows you, but doesn’t allow this.'],
    [404, 'The server has no such repository, or you have no access to it.'],
    [503, '127.0.0.1 has trouble right now.'],
  ])('to a server that answers %i', async (code, problem) => {
    const test = await connectedTo(`${base}/${code}/a/b.git`);
    expect(await testConnection(test.repo, 'origin')).toMatchObject({ reads: false, pushes: null, problem });
  });

  it('to nowhere', async () => {
    const [closed, unknown, folder, empty] = await Promise.all([
      connectedTo('http://127.0.0.1:1/x.git'),
      connectedTo('https://gitplex.invalid/x.git'),
      connectedTo(join(await TestRepo.create().then(({ root }) => root), 'gone')),
      connectedTo('x'),
    ]);
    await empty.git('config', 'remote.origin.url', '');
    expect(await testConnection(closed.repo, 'origin')).toMatchObject({ problem: '127.0.0.1 didn’t answer.' });
    expect(await testConnection(unknown.repo, 'origin')).toMatchObject({ problem: 'There’s no server named gitplex.invalid, or you’re offline.' });
    expect(await testConnection(folder.repo, 'origin')).toMatchObject({ problem: 'There’s no Git repository in that folder.' });
    expect((await testConnection(empty.repo, 'origin')).reads).toBe(false);
    await expect(testConnection(folder.repo, 'other')).rejects.toThrow('There’s no remote named “other”.');
  });

  it('through SSH, with a key that the server doesn’t know', async () => {
    const test = await connectedTo('git@gitplex.example:a/b.git');
    await test.git('config', 'core.sshCommand', 'f() { echo "git@gitplex.example: Permission denied (publickey)." >&2; exit 255; }; f');
    expect(await testConnection(test.repo, 'origin')).toMatchObject({ reads: false, problem: 'gitplex.example doesn’t know your SSH key.' });
  });

  it('never shows a password', async () => {
    const test = await connectedTo(`${base.replace('//', '//ada:hunter2@')}/401/a/b.git`);
    const result = await testConnection(test.repo, 'origin');
    expect(result.reads).toBe(false);
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('can be cancelled', async () => {
    const { local } = await TestRepo.withRemote();
    await expect(testConnection(local.repo, 'origin', AbortSignal.abort())).rejects.toMatchObject({ kind: 'cancelled' });
  });
});
