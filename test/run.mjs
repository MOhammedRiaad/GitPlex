// Starts Vitest from a folder path with an uppercase drive letter. VS Code terminals on Windows use
// "d:\", while Node resolves modules to "D:\", and Vitest then loads twice and can't find its tests.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..').replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs').replace(
  /^[a-z]:/,
  (drive) => drive.toUpperCase(),
);
const { status } = spawnSync(process.execPath, [vitest, ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
process.exit(status ?? 1);
