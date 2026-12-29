import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureGlobal } from 'fast-check';

// Keep the developer's own Git settings, hooks, keys and signing out of the tests.
const folder = mkdtempSync(join(tmpdir(), 'gitplex-config-'));
// Git before 2.32 only looks for this name in the home folder.
const config = join(folder, '.gitconfig');
writeFileSync(
  config,
  [
    '[user]\n\tname = Test User\n\temail = test@example.com',
    '[init]\n\tdefaultBranch = main',
    '[core]\n\tautocrlf = false',
    '[commit]\n\tgpgSign = false',
    '[gc]\n\tauto = 0',
    '[protocol "file"]\n\tallow = always',
    '',
  ].join('\n'),
);
process.env['GIT_CONFIG_GLOBAL'] = config;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';
// SSH keys are looked up in the home folder. GPG creates its folder just by being asked, so it’s one that nobody uses.
process.env['HOME'] = folder;
process.env['USERPROFILE'] = folder;
process.env['GNUPGHOME'] = join(folder, 'gnupg');

// Looking for a smaller example takes minutes with real repositories, and then the test only times out
// and never says what failed.
configureGlobal({ endOnFailure: true });
