// Runs the built extension inside a separate copy of VS Code, on a throwaway repository.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTests } from '@vscode/test-electron';

const root = join(import.meta.dirname, '../..');
const folder = mkdtempSync(join(tmpdir(), 'gitplex-e2e-'));
const project = join(folder, 'project');
const git = (...args) => execFileSync('git', ['-C', project, ...args]);

let failed = false;
try {
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', project]);
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgSign', 'false');
  writeFileSync(join(project, 'README.md'), 'first\n');
  git('add', '--all');
  git('commit', '--quiet', '--message', 'Initial commit');
  writeFileSync(join(project, 'README.md'), 'second\n');

  // Set when this runs in a VS Code terminal, and would start Electron as plain Node.
  delete process.env['ELECTRON_RUN_AS_NODE'];
  const open = (workspace, env = {}) =>
    runTests({
      version: process.env['VSCODE_TEST_VERSION'] ?? 'stable',
      extensionDevelopmentPath: root,
      extensionTestsPath: join(import.meta.dirname, 'suite.cjs'),
      extensionTestsEnv: env,
      launchArgs: [
        workspace,
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
        `--user-data-dir=${join(folder, 'user')}`,
        `--extensions-dir=${join(folder, 'extensions')}`,
      ],
    });
  await open(project);
  // Once more in a folder that has no repository.
  const plain = join(folder, 'plain');
  mkdirSync(plain);
  writeFileSync(join(plain, 'README.md'), 'no repository here\n');
  await open(plain, { GITPLEX_E2E_EMPTY: '1' });
} catch (error) {
  console.error(error);
  failed = true;
} finally {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // Windows can hold on to files for a moment after VS Code exits. The system cleans up later.
  }
}
process.exit(failed ? 1 : 0);
