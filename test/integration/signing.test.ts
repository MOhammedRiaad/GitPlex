import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSigning } from '../../src/core/git/signing';
import { gitSupports } from '../helpers/gitVersion';
import { TestRepo, temporaryFolder } from '../helpers/testRepo';

afterEach(() => vi.unstubAllEnvs());

/** A home folder with an SSH key in it, so that tests never see or use the developer’s own. */
async function homeWithKey(passphrase = '') {
  const home = await temporaryFolder();
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  expect(homedir()).toBe(home);
  await mkdir(join(home, '.ssh'));
  const file = join(home, '.ssh/id_ed25519');
  const { status, stderr } = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', passphrase, '-C', 'ada@example.com', '-f', file], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (status !== 0) throw new Error(`ssh-keygen: ${stderr}`);
  return { home, key: `${file}.pub`.replaceAll('\\', '/') };
}

const signature = async (test: TestRepo) => (await test.repo.commit(await test.git('rev-parse', 'HEAD'))).signature;

describe.skipIf(!gitSupports(2, 34))('signing with an SSH key', () => {
  it('signs new commits, and stops again', async () => {
    const { key } = await homeWithKey();
    const test = await TestRepo.create();
    expect(await readSigning(test.repo)).toEqual({
      enabled: false,
      key: null,
      keys: [{ format: 'ssh', key, label: 'id_ed25519 (ada@example.com)' }],
      ssh: true,
    });
    await test.performOk({ type: 'startSigning', format: 'ssh', key, everywhere: false });
    expect(await readSigning(test.repo)).toMatchObject({ enabled: true, key });
    await test.write('README.md', 'signed\n');
    await test.performOk({ type: 'commit', message: 'Signed', amend: false, all: true });
    // Git can only check SSH signatures with a list of people and their keys.
    expect(await signature(test)).toEqual({ status: 'unchecked', signer: null });

    const signers = join(await temporaryFolder(), 'signers');
    await writeFile(signers, `ada@example.com ${await readFile(key, 'utf8')}`);
    await test.git('config', 'gpg.ssh.allowedSignersFile', signers);
    expect(await signature(test)).toEqual({ status: 'good', signer: 'ada@example.com' });

    // Showing signatures in every log must not end up in what we read.
    await test.git('config', 'log.showSignature', 'true');
    expect(await test.repo.log(5)).toMatchObject({ commits: [{ subject: 'Signed' }, { subject: 'Initial commit' }] });
    expect((await test.service.state()).undo).toMatchObject({ label: expect.stringContaining('Signed') });

    await test.performOk({ type: 'stopSigning' });
    await test.write('README.md', 'not signed\n');
    await test.performOk({ type: 'commit', message: 'Plain', amend: false, all: true });
    expect(await signature(test)).toBeNull();
    expect(await test.plan({ type: 'stopSigning' })).toMatchObject({ ok: false });
  });

  it('changes nothing when the key doesn’t work', async () => {
    const { key } = await homeWithKey('secret phrase');
    const test = await TestRepo.create();
    const failed = await test.perform({ type: 'startSigning', format: 'ssh', key, everywhere: false });
    expect(failed).toMatchObject({ status: 'failed', suggestion: expect.any(String) });
    expect(await readSigning(test.repo)).toMatchObject({ enabled: false, key: null });
  });

  it('can count for every project, also when this one said something else', async () => {
    const { home, key } = await homeWithKey();
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'gitconfig'));
    await writeFile(join(home, 'gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n');
    const [test, other] = [await TestRepo.create(), await TestRepo.create()];
    await test.git('config', 'commit.gpgSign', 'false');
    await test.performOk({ type: 'startSigning', format: 'ssh', key, everywhere: true });
    expect(await readSigning(test.repo)).toMatchObject({ enabled: true, key });
    expect(await readSigning(other.repo)).toMatchObject({ enabled: true, key });
  });

  it('refuses a key that nobody has seen, because Git could run it as a program', async () => {
    await homeWithKey();
    const test = await TestRepo.create();
    for (const key of ['/tmp/other.pub', 'key::ssh-ed25519 AAAA', '--exec']) {
      expect(await test.plan({ type: 'startSigning', format: 'ssh', key, everywhere: false })).toMatchObject({ ok: false });
    }
  });

});

it('works without any key', async () => {
  const test = await TestRepo.create();
  expect(await readSigning(test.repo)).toMatchObject({ enabled: false, key: null, keys: [], ssh: gitSupports(2, 34) });
});
