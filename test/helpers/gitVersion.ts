import { execFileSync } from 'node:child_process';
import { parseGitVersion, versionAtLeast } from '../../src/core/git/parsers';

const version = parseGitVersion(execFileSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }));

/** Whether the installed Git has something that came after 2.25, the oldest version GitPlex works with. */
export function gitSupports(major: number, minor: number): boolean {
  return versionAtLeast(version, major, minor);
}
