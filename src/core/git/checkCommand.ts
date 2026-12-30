import { readFileSync } from 'node:fs';
import { open, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { type BisectSnapshot, readAnswers, readBisectSnapshot, readBisectState, sameBisect, writeBisectSnapshot } from './bisect';
import { GitError } from './errors';
import { isObjectId, type Repository } from './repository';

/** Where the output of the command goes, because Git doesn’t pass it on in every version. */
const OUTPUT_FILE = 'gitplex-check';
const MAX_OUTPUT = 4000;
/** Ends the search, like every code from 128 on. A program rarely uses this one itself. */
const NOT_FOUND = 253;

/**
 * Git takes most codes for “broken”, also those that the shell gives when it can’t find or read the command.
 * With a typo, it would blame the wrong commit.
 * And after 254, it ends with the same code as when only versions are left that can’t be tested. The shell gets the file as $0, and the command as $1.
 */
const WRAPPER = [
  // Windows loses track of which program started which here, but the shell has them all in one group.
  ...(process.platform === 'win32' ? ['{ read group </proc/$$/pgid && echo "$group" >"$0-group"; } 2>/dev/null'] : []),
  // The shell of Ubuntu 20.04 also refuses good commands when it gets them with -c here.
  `printf '%s\\n' "$1" | sh -n >"$0" 2>&1 || exit ${NOT_FOUND}`,
  'sh -c "$1" >"$0" 2>&1 </dev/null',
  'code=$?',
  `case $code in 126|127) exit ${NOT_FOUND};; 253|254) exit 255;; esac`,
  'exit $code',
].join('\n');

/** The command didn’t answer whether this version works. */
export class CheckStopped extends Error {
  constructor(
    readonly reason: 'not-found' | 'crashed',
    readonly code: number,
    readonly output: string,
    readonly details: string,
  ) {
    super('The command stopped the search.');
  }
}

/** Tries a command on one version after the other, until Git knows which commit broke it. Returns what to say about it. */
export async function runCheck(repo: Repository, command: string, signal?: AbortSignal): Promise<string> {
  const file = join(repo.gitDir, OUTPUT_FILE);
  const [before, snapshot] = await Promise.all([readAnswers(repo), readBisectSnapshot(repo)]);
  let stopped: StopPoint | null = null;
  // This has to come first, so that it sees everything as it is before anything stops.
  const onAbort = () => (stopped = readStopPoint(repo));
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await repo.run(['bisect', 'run', 'sh', '-c', WRAPPER, file.replaceAll('\\', '/'), command], {
      signal,
      wholeTree: true,
      // Git reports with 2 that only versions are left that can’t be tested.
      okCodes: [0, 2],
    });
    const [state, answers] = await Promise.all([readBisectState(repo), readAnswers(repo)]);
    return describeResult(state?.result?.map(({ subject }) => subject) ?? [], answers.slice(before.length));
  } catch (error) {
    if (stopped) await stopGroup(repo, `${file}-group`);
    if (stopped && snapshot) await takeBackLast(repo, snapshot, stopped);
    const code = error instanceof GitError ? Number(/exit code (-?\d+) from/.exec(error.stderr)?.[1] ?? 0) : 0;
    if (code === 0) throw error;
    throw new CheckStopped(code === NOT_FOUND ? 'not-found' : 'crashed', code, await readEnd(file), (error as GitError).stderr);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await Promise.all([file, `${file}-group`].map((path) => rm(path, { force: true }).catch(() => undefined)));
  }
}

/** Stops what’s left of the command. Git brings the shell that knows about it. */
async function stopGroup(repo: Repository, file: string): Promise<void> {
  const group = Number(await readFile(file, 'utf8').catch(() => ''));
  if (!Number.isSafeInteger(group) || group <= 1) return;
  // It fails when everything has stopped already.
  await repo.run(['-c', `alias.gitplex-stop=!kill -s TERM -- -${group}`, 'gitplex-stop']).catch(() => undefined);
}

export interface StopPoint {
  log: string;
  /** The version that Git was trying out. */
  version: string;
}

export function readStopPoint(repo: Repository): StopPoint {
  const read = (name: string) => {
    try {
      return readFileSync(join(repo.gitDir, name), 'utf8');
    } catch {
      return '';
    }
  };
  const log = read('BISECT_LOG');
  // Git may be writing the last line right now.
  return { log: log.slice(0, log.lastIndexOf('\n') + 1), version: read('BISECT_EXPECTED_REV').trim() };
}

/**
 * Stopping the command can look like a failure to Git, just before Git stops too. Then it notes the
 * version as broken, which would lead the search the wrong way. So go back to what it knew before.
 */
export async function takeBackLast(repo: Repository, before: BisectSnapshot, { log, version }: StopPoint): Promise<void> {
  const [now, state] = await Promise.all([readBisectSnapshot(repo), readBisectState(repo)]);
  if (!now || !state || !log.startsWith(before.files['BISECT_LOG'] ?? '')) return;
  const refs = { ...before.refs };
  for (const [, answer, oid] of log.slice(before.files['BISECT_LOG']?.length ?? 0).matchAll(/^# ([\w-]+): \[([0-9a-f]+)\]/gm)) {
    if (answer === state.terms.bad) refs[`refs/bisect/${answer}`] = oid!;
    else if (answer === state.terms.good || answer === 'skip') refs[`refs/bisect/${answer}-${oid}`] = oid!;
  }
  const target = { files: { ...now.files, BISECT_LOG: log, ...(version ? { BISECT_EXPECTED_REV: `${version}\n` } : {}) }, refs };
  if (sameBisect(now, target)) return;
  await writeBisectSnapshot(repo, target);
  // When files are in the way, any other version is as good to go on with.
  if (isObjectId(version)) await repo.run(['checkout', '--quiet', '--detach', version]).catch(() => undefined);
}

function describeResult(found: string[], answers: string[]): string {
  if (found.length === 0) return 'The command tried what it could. Look at the versions that are left.';
  const result = found.length === 1 ? `Found it: “${found[0]}” broke it.` : `It was one of ${found.length} commits. The command couldn’t test the others.`;
  const tested = answers.filter((answer) => answer !== 'skip');
  if (tested.length < 2 || new Set(tested).size > 1) return result;
  // That can be right, but it’s also what a command gives that has nothing to do with the problem.
  return tested[0] === 'good'
    ? `${result} The command worked every time, so make sure that it fails on the broken version.`
    : `${result} The command failed every time, so make sure that it works on the version that still worked.`;
}

async function readEnd(file: string): Promise<string> {
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) return '';
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, MAX_OUTPUT);
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    return plainText(buffer.toString('utf8')).trim();
  } finally {
    await handle.close();
  }
}

/** Programs often write in color, for a terminal. */
export function plainText(output: string): string {
  // eslint-disable-next-line no-control-regex
  return output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}
