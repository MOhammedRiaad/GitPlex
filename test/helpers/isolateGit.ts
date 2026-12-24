import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Keep the developer's own Git settings, hooks and signing out of the tests.
const folder = mkdtempSync(join(tmpdir(), 'git-ui-config-'));
const config = join(folder, 'gitconfig');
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
