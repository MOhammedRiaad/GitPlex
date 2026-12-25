import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSigning } from '../../src/core/git/signing';
import { TestRepo, temporaryFolder } from '../helpers/testRepo';

afterEach(() => vi.unstubAllEnvs());

/** Git for Windows brings its own GPG that only Git finds. */
const throughGit = (test: TestRepo, command: string) => test.git('-c', `alias.t=!${command}`, 't');

describe('signing with a GPG key', () => {
  it('finds the key, signs with it, and checks the result', async ({ skip }) => {
    // Its own folder for keys, so the developer’s stay out of it.
    const keys = join(await temporaryFolder(), 'gnupg');
    await mkdir(keys, { mode: 0o700 });
    vi.stubEnv('GNUPGHOME', process.platform === 'win32' ? keys.replace(/^([A-Z]):/i, '/$1').replaceAll('\\', '/') : keys);
    const test = await TestRepo.create();
    const available = await throughGit(test, 'gpg --version').then(
      () => true,
      () => false,
    );
    if (!available && !process.env['CI']) skip('GPG isn’t installed.');

    expect((await readSigning(test.repo)).keys).toEqual([]);
    try {
      await throughGit(
        test,
        `gpg --batch --quiet --passphrase '' --quick-generate-key 'Ada: Lovelace <ada@example.com>' ed25519 sign never`,
      );
      const { keys: found, enabled } = await readSigning(test.repo);
      expect(enabled).toBe(false);
      expect(found).toEqual([
        { format: 'openpgp', key: expect.stringMatching(/^[0-9A-F]{40}$/), label: 'Ada: Lovelace <ada@example.com>' },
      ]);
      const { key } = found[0]!;
      await test.performOk({ type: 'startSigning', format: 'openpgp', key, everywhere: false });
      await test.write('README.md', 'signed\n');
      await test.performOk({ type: 'commit', message: 'Signed', amend: false, all: true });
      const { signature } = await test.repo.commit(await test.git('rev-parse', 'HEAD'));
      expect(signature).toEqual({ status: 'good', signer: 'Ada: Lovelace <ada@example.com>' });
      // People also write down only the end of the ID, or an email address.
      for (const name of [key.slice(-16), `0x${key.slice(-8)}!`, 'ada@example.com']) {
        await test.git('config', 'user.signingKey', name);
        expect((await readSigning(test.repo)).key).toBe(key);
      }
    } finally {
      // GPG leaves programs running that use the folder.
      await throughGit(test, 'gpgconf --kill all').catch(() => undefined);
    }
  });
});
