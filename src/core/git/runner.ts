import { execFile, spawn } from 'node:child_process';
import { hidePassword } from '../../shared/quote';
import { describeGitFailure, GitError } from './errors';
import { parseGitVersion } from './parsers';

/** Default cap on stdout bytes to prevent extension-host OOM on huge files/diffs. */
const DEFAULT_MAX_BUFFER = 256 * 1024 * 1024;
/** Cap retained stderr bytes so noisy hooks cannot exhaust memory. */
const MAX_STDERR_BYTES = 2 * 1024 * 1024;

export interface RunOptions {
  stdin?: string | Buffer;
  env?: Record<string, string>;
  /** Exit codes that count as success. Defaults to only 0. */
  okCodes?: readonly number[];
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Also stop what Git started when this stops. Git doesn’t do that by itself for every command. */
  wholeTree?: boolean;
  /** Takes the output as it arrives. It isn’t kept, so the result has none. */
  onStdout?: (chunk: Buffer) => void;
  /** Maximum stdout bytes before terminating Git with a `too-large` error. Defaults to 256 MB. */
  maxBuffer?: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface CommandLogEntry {
  args: readonly string[];
  code: number | null;
  durationMs: number;
  stderr: string;
}

export interface GitRunnerOptions {
  gitPath?: string;
  /** Extra variables for every process. */
  env?: Record<string, string>;
  onCommand?: (entry: CommandLogEntry) => void;
}

/**
 * Variables that point Git at another repository or program, for example when VS Code was started from
 * a hook. GIT_CONFIG_COUNT and its settings stay: people use them on purpose, and Git in a terminal
 * follows them too.
 */
const REPOSITORY_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_PREFIX',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_NOTES_REF',
  'GIT_CONFIG_PARAMETERS',
  'GIT_EXTERNAL_DIFF',
  'GIT_TEXTCONV',
  'GIT_SEQUENCE_EDITOR',
  'GIT_EXEC_PATH',
];

/** Runs git processes. Never uses a shell, so arguments can’t be reinterpreted. */
export class GitRunner {
  private readonly gitPath: string;
  private readonly env: NodeJS.ProcessEnv;
  private installedVersion: Promise<[number, number, number]> | undefined;
  private readonly onCommand: ((entry: CommandLogEntry) => void) | undefined;

  constructor(options: GitRunnerOptions = {}) {
    this.gitPath = options.gitPath ?? 'git';
    this.onCommand = options.onCommand;
    this.env = {
      ...withoutRepositoryVariables(process.env),
      LANGUAGE: 'en',
      LC_ALL: 'en_US.UTF-8',
      LANG: 'en_US.UTF-8',
      GIT_PAGER: 'cat',
      // Nothing can answer a prompt or an editor here, so fail or accept defaults instead of hanging.
      GIT_TERMINAL_PROMPT: '0',
      GIT_EDITOR: 'true',
      ...options.env,
    };
  }

  async run(cwd: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
    const result = await this.runBuffer(cwd, args, options);
    return { ...result, stdout: result.stdout.toString('utf8') };
  }

  /** The installed version. Asked once, because every repository needs it. */
  version(cwd: string): Promise<[number, number, number]> {
    this.installedVersion ??= this.read(cwd, ['--version']).then(({ stdout }) => parseGitVersion(stdout));
    this.installedVersion.catch(() => (this.installedVersion = undefined));
    return this.installedVersion;
  }

  /** Runs a command that only reads, without taking locks that could block other git processes. */
  read(cwd: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
    return this.run(cwd, args, { ...options, env: { GIT_OPTIONAL_LOCKS: '0', ...options.env } });
  }

  runBuffer(
    cwd: string,
    args: readonly string[],
    options: RunOptions = {},
  ): Promise<{ stdout: Buffer; stderr: string; code: number }> {
    const started = Date.now();
    const okCodes = options.okCodes ?? [0];
    const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;

    if (options.signal?.aborted) {
      return Promise.reject(new GitError({ kind: 'cancelled', message: 'Cancelled.' }, args, null, ''));
    }
    return new Promise((resolve, reject) => {
      const stdout: Buffer[] = [];
      let stdoutBytes = 0;
      const stderr: Buffer[] = [];
      let stderrBytes = 0;
      let settled = false;
      let stoppedBy: 'timeout' | 'cancelled' | 'max-buffer' | null = null;
      let killFallback: ReturnType<typeof setTimeout> | undefined;

      const child = spawn(this.gitPath, args, {
        cwd,
        env: { ...this.env, ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        // Gives it a process group of its own, which can be stopped as a whole.
        detached: Boolean(options.wholeTree) && process.platform !== 'win32',
      });

      const stop = (reason: 'timeout' | 'cancelled' | 'max-buffer') => {
        if (stoppedBy !== null) return;
        stoppedBy = reason;
        terminateTree(child, options.wholeTree);
        // If orphaned grandchildren keep stdio pipes open, settle anyway after a short grace period.
        killFallback = setTimeout(() => {
          child.kill();
          finish(null);
        }, 1500);
      };
      const onAbort = () => stop('cancelled');
      const timer = options.timeoutMs ? setTimeout(() => stop('timeout'), options.timeoutMs) : undefined;
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (code: number | null, spawnError?: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(killFallback);
        options.signal?.removeEventListener('abort', onAbort);
        const errorText = Buffer.concat(stderr).toString('utf8');
        const output = stoppedBy === 'max-buffer' ? Buffer.alloc(0) : Buffer.concat(stdout);
        const safeStderr = hidePassword(spawnError ? spawnError.message : errorText);
        this.onCommand?.({
          args,
          code,
          durationMs: Date.now() - started,
          stderr: safeStderr,
        });

        if (spawnError) {
          reject(new GitError(describeSpawnError(spawnError), args, null, safeStderr));
        } else if (stoppedBy === 'timeout') {
          reject(new GitError({ kind: 'timeout', message: 'Git took too long, so it was stopped.' }, args, code, safeStderr));
        } else if (stoppedBy === 'cancelled') {
          reject(new GitError({ kind: 'cancelled', message: 'Cancelled.' }, args, code, safeStderr));
        } else if (stoppedBy === 'max-buffer') {
          reject(new GitError({ kind: 'too-large', message: 'Git produced too much output to read safely.' }, args, code, safeStderr));
        } else if (code !== null && okCodes.includes(code)) {
          resolve({ stdout: output, stderr: errorText, code });
        } else {
          // Merge and commit report some failures, such as conflicts, on stdout.
          const combined = hidePassword(`${errorText}\n${output.subarray(0, 64 * 1024).toString('utf8')}`);
          reject(new GitError(describeGitFailure(combined), args, code, combined.trim()));
        }
      };

      child.on('error', (error) => finish(null, error));
      child.on('close', (code) => finish(code));
      child.stdout.on('data', (chunk: Buffer) => {
        if (stoppedBy !== null) return;
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxBuffer) {
          stop('max-buffer');
          return;
        }
        if (options.onStdout) options.onStdout(chunk);
        else stdout.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBytes >= MAX_STDERR_BYTES) return;
        const remaining = MAX_STDERR_BYTES - stderrBytes;
        stderr.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        stderrBytes += Math.min(chunk.length, remaining);
      });
      // Git may exit before it reads all input. The exit code already tells that story.
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.stdin);
    });
  }
}

/**
 * What another program prints, such as GPG, or nothing when it fails. No shell, like for Git. This file is
 * the only one that starts programs.
 */
export function outputOf(program: string, args: readonly string[], { timeoutMs, maxBuffer }: { timeoutMs: number; maxBuffer: number }): Promise<string> {
  return new Promise((resolve) => {
    execFile(program, args, { timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : stdout));
  });
}

function terminateTree(child: ReturnType<typeof spawn>, wholeTree = false): void {
  if (process.platform !== 'win32' && child.pid && wholeTree) {
    try {
      process.kill(-child.pid);
      return;
    } catch {
      // The group is gone already.
    }
  }
  if (process.platform !== 'win32' || !child.pid) return void child.kill();
  // Windows doesn’t stop what Git started, such as ssh or a hook. This finds those through Git, so Git
  // itself has to be there until it’s done.
  const kill = () => void child.kill();
  spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', kill).on('close', kill);
}

function withoutRepositoryVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of REPOSITORY_VARIABLES) delete copy[name];
  return copy;
}

function describeSpawnError(error: NodeJS.ErrnoException) {
  return error.code === 'ENOENT'
    ? {
        kind: 'git-missing' as const,
        message: 'Git wasn’t found on this computer, or the folder no longer exists.',
        suggestion: 'Install Git from git-scm.com, or set “git.path” in the VS Code settings.',
      }
    : { kind: 'unknown' as const, message: `Git couldn’t start: ${error.message}` };
}
