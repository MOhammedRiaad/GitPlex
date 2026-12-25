import { spawnSync } from 'node:child_process';

/** Git LFS is a separate program, so not every computer has it. */
export const hasLfs = spawnSync('git', ['lfs', 'version'], { windowsHide: true }).status === 0;

if (!hasLfs && process.env['CI']) throw new Error('Install Git LFS, or its tests get skipped.');
