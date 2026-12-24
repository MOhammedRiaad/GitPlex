import { spawn } from 'node:child_process';
import { describeGitFailure, GitError } from './errors';
import { parseGitVersion } from './parsers';

export interface RunOptions {
  stdin?: string | Buffer;
  env?: Record<string, string>;
  /** Exit codes that count as success. Defaults to only 0. */
  okCodes?: readonly number[];
  signal?: AbortSignal;
  timeoutMs?: number;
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

/** Variables that point git at another repository, for example when VS Code was started from a hook. */
const REPOSITORY_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_PREFIX',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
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

    return new Promise((resolve, reject) => {
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let settled = false;
      let stoppedBy: 'timeout' | 'cancelled' | null = null;

      const child = spawn(this.gitPath, args, {
        cwd,
        env: { ...this.env, ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const stop = (reason: 'timeout' | 'cancelled') => {
        stoppedBy ??= reason;
        child.kill();
      };
      const onAbort = () => stop('cancelled');
      const timer = options.timeoutMs ? setTimeout(() => stop('timeout'), options.timeoutMs) : undefined;
      if (options.signal?.aborted) onAbort();
      else options.signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (code: number | null, spawnError?: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        const errorText = Buffer.concat(stderr).toString('utf8');
        const output = Buffer.concat(stdout);
        this.onCommand?.({
          args,
          code,
          durationMs: Date.now() - started,
          stderr: spawnError ? spawnError.message : errorText,
        });

        if (spawnError) {
          reject(new GitError(describeSpawnError(spawnError), args, null, spawnError.message));
        } else if (stoppedBy === 'timeout') {
          reject(new GitError({ kind: 'timeout', message: 'Git took too long, so it was stopped.' }, args, code, errorText));
        } else if (stoppedBy === 'cancelled') {
          reject(new GitError({ kind: 'cancelled', message: 'Cancelled.' }, args, code, errorText));
        } else if (code !== null && okCodes.includes(code)) {
          resolve({ stdout: output, stderr: errorText, code });
        } else {
          // Merge and commit report some failures, such as conflicts, on stdout.
          const combined = `${errorText}\n${output.subarray(0, 64 * 1024).toString('utf8')}`;
          reject(new GitError(describeGitFailure(combined), args, code, combined.trim()));
        }
      };

      child.on('error', (error) => finish(null, error));
      child.on('close', (code) => finish(code));
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      // Git may exit before it reads all input. The exit code already tells that story.
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.stdin);
    });
  }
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
