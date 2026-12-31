import { spawnSync } from 'node:child_process';

const found = spawnSync('git', ['lfs', 'version'], { windowsHide: true, encoding: 'utf8' });

/** Git LFS is a separate program, so not every computer has it. */
export const hasLfs = found.status === 0;

const [major = 0, minor = 0] = (/^git-lfs\/(\d+)\.(\d+)/.exec(found.stdout ?? '') ?? []).slice(1).map(Number);

/** Before 2.10, Git LFS takes a remote that’s a folder for a web address, and can’t upload to it. */
export const lfsUploadsToFolders = hasLfs && (major > 2 || (major === 2 && minor >= 10));

if (!hasLfs && process.env['CI']) throw new Error('Install Git LFS, or its tests get skipped.');
