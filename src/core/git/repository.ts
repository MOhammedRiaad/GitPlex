import { access, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type {
  CommitDetails,
  CommitSummary,
  FileChange,
  InProgressKind,
  LogPage,
  Ref,
} from '../../shared/types';
import { GitError } from './errors';
import {
  LOG_FORMAT,
  parseLog,
  parseNameStatus,
  parseRefs,
  parseStashes,
  parseStatus,
  type ParsedStatus,
  REF_FORMAT,
  STASH_FORMAT,
  STATUS_ARGS,
  type StoredStash,
  versionAtLeast,
} from './parsers';
import type { GitRunner, RunOptions, RunResult } from './runner';

export const MINIMUM_GIT_VERSION = [2, 25] as const;
const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export function isObjectId(value: string): boolean {
  return OBJECT_ID.test(value);
}

/** Read access to one repository, plus the raw `run` that operations build on. */
export class Repository {
  private constructor(
    readonly runner: GitRunner,
    readonly root: string,
    /** Git folder of this worktree. Holds HEAD, the index and merge state. */
    readonly gitDir: string,
    /** Git folder shared by all worktrees. Holds branches and objects. */
    readonly commonDir: string,
    readonly gitVersion: readonly [number, number, number],
  ) {}

  /** Opens the repository that contains `path`. Rejects with `not-a-repository` when there is none. */
  static async open(runner: GitRunner, path: string): Promise<Repository> {
    const version = await runner.version(path);
    if (!versionAtLeast(version, ...MINIMUM_GIT_VERSION)) {
      throw new GitError(
        {
          kind: 'git-missing',
          message: `Git UI needs Git ${MINIMUM_GIT_VERSION.join('.')} or newer, and this computer has ${version.join('.')}.`,
          suggestion: 'Update Git from git-scm.com.',
        },
        ['--version'],
        0,
        '',
      );
    }
    const flags = ['--show-toplevel', '--absolute-git-dir', '--git-common-dir'];
    const { stdout } = await runner.read(path, ['rev-parse', ...flags]);
    const [root, gitDir, commonDir] = stdout.split(/\r?\n/) as [string, string, string];
    const absoluteCommon = /^([a-zA-Z]:)?[\\/]/.test(commonDir) ? commonDir : join(path, commonDir);
    return new Repository(runner, root, gitDir, absoluteCommon, version);
  }

  get name(): string {
    return basename(this.root);
  }

  run(args: readonly string[], options?: RunOptions): Promise<RunResult> {
    return this.runner.run(this.root, args, options);
  }

  read(args: readonly string[], options?: RunOptions): Promise<RunResult> {
    return this.runner.read(this.root, args, options);
  }

  supports(major: number, minor: number): boolean {
    return versionAtLeast(this.gitVersion, major, minor);
  }

  async status(): Promise<ParsedStatus> {
    return parseStatus((await this.read(STATUS_ARGS)).stdout);
  }

  async refs(): Promise<Ref[]> {
    const { stdout } = await this.read([
      'for-each-ref',
      `--format=${REF_FORMAT}`,
      'refs/heads',
      'refs/remotes',
      'refs/tags',
    ]);
    return parseRefs(stdout);
  }

  async remotes(): Promise<string[]> {
    return (await this.read(['remote'])).stdout.split('\n').filter(Boolean);
  }

  async inProgress(): Promise<InProgressKind | null> {
    const has = (name: string) => exists(join(this.gitDir, name));
    // A rebase can also leave CHERRY_PICK_HEAD behind, so look for it first.
    if (await has('rebase-merge')) return 'rebase';
    if ((await has('rebase-apply')) && !(await has('rebase-apply/applying'))) return 'rebase';
    if (await has('MERGE_HEAD')) return 'merge';
    if (await has('CHERRY_PICK_HEAD')) return 'cherry-pick';
    if (await has('REVERT_HEAD')) return 'revert';
    return null;
  }

  /** Newest first. */
  async stashes(): Promise<StoredStash[]> {
    // Most repositories have none, and looking for the file is much cheaper than starting Git.
    const [log, reftable] = await Promise.all(['logs/refs/stash', 'reftable'].map((name) => exists(join(this.commonDir, name))));
    if (!log && !reftable) return [];
    const { stdout } = await this.read(['log', '-g', '-z', `--format=${STASH_FORMAT}`, 'refs/stash', '--'], {
      okCodes: [0, 128],
    });
    return parseStashes(stdout);
  }

  /** Paths in a stash, including files Git wasn’t tracking yet. */
  async stashFiles(oid: string): Promise<string[]> {
    const parents = (await this.find(oid))?.parents ?? [];
    const [changed, untracked] = await Promise.all([
      this.read(['diff-tree', '-r', '-z', '--name-only', '--no-renames', `${oid}^1`, oid]),
      parents[2] ? this.read(['ls-tree', '-r', '-z', '--name-only', parents[2]]) : null,
    ]);
    return [...changed.stdout.split('\0'), ...(untracked?.stdout.split('\0') ?? [])].filter(Boolean);
  }

  /** How far a rebase is, or null when Git doesn’t say. */
  async rebaseStep(): Promise<{ current: number; total: number } | null> {
    const read = (name: string) => readFile(join(this.gitDir, name), 'utf8').then(Number, () => 0);
    const [current, total] = await Promise.all([read('rebase-merge/msgnum'), read('rebase-merge/end')]);
    return current > 0 && total > 0 ? { current, total } : null;
  }

  /** Commits that only Git’s log of past positions still knows, newest first. */
  async lostCommits(stashes: readonly string[], limit = 200): Promise<CommitSummary[]> {
    const reachable = ['--branches', '--tags', '--remotes', 'HEAD', ...stashes];
    const { stdout, code } = await this.read(
      ['log', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit}`, '--reflog', '--not', ...reachable, '--'],
      { okCodes: [0, 128] },
    );
    return code === 0 ? parseLog(stdout) : [];
  }

  /** History of every branch, tag and HEAD, children before parents. */
  async log(limit: number): Promise<LogPage> {
    const hasHead = (await this.resolve('HEAD')) !== null;
    const { stdout } = await this.read([
      'log',
      '-z',
      `--format=${LOG_FORMAT}`,
      '--topo-order',
      `--max-count=${limit + 1}`,
      '--branches',
      '--remotes',
      '--tags',
      ...(hasHead ? ['HEAD'] : []),
      '--',
    ]);
    const commits = parseLog(stdout);
    return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
  }

  /** Commits selected by `revisions`, newest first, with the total even when the list is cut. */
  async commits(revisions: readonly string[], limit = 20): Promise<{ items: CommitSummary[]; total: number }> {
    const log = await this.read(['log', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit + 1}`, ...revisions, '--']);
    const items = parseLog(log.stdout);
    if (items.length <= limit) return { items, total: items.length };
    const count = await this.read(['rev-list', '--count', ...revisions, '--']);
    return { items: items.slice(0, limit), total: Number(count.stdout) };
  }

  /** The commit that `revision` names, with its summary, or null. */
  async find(revision: string): Promise<CommitSummary | null> {
    if (revision.startsWith('-')) return null;
    const { stdout, code } = await this.read(
      ['log', '-1', '-z', `--format=${LOG_FORMAT}`, `${revision}^{commit}`, '--'],
      { okCodes: [0, 128] },
    );
    return code === 0 ? (parseLog(stdout)[0] ?? null) : null;
  }

  /** How many commits each side has that the other doesn’t. */
  async distance(ours: string, theirs: string): Promise<{ ahead: number; behind: number }> {
    const { stdout } = await this.read(['rev-list', '--left-right', '--count', `${ours}...${theirs}`, '--']);
    const [ahead, behind] = stdout.trim().split('\t');
    return { ahead: Number(ahead), behind: Number(behind) };
  }

  async commit(oid: string): Promise<CommitDetails> {
    const { stdout } = await this.read(['log', '-1', '-z', `--format=${LOG_FORMAT}%x00%b`, oid, '--']);
    const fields = stdout.split('\0');
    const [summary] = parseLog(fields.slice(0, 6).join('\0'));
    if (!summary) throw new Error(`Commit ${oid} wasn’t found.`);
    const [files, published] = await Promise.all([this.commitFiles(summary), this.isPublished(oid)]);
    return { ...summary, body: (fields[6] ?? '').trim(), files, published };
  }

  /** Files changed by a commit. Merges are compared with their first parent. */
  private async commitFiles(commit: CommitSummary): Promise<FileChange[]> {
    const range = commit.parents[0] ? [commit.parents[0], commit.oid] : ['--root', commit.oid];
    const { stdout } = await this.read([
      'diff-tree',
      '-r',
      '-z',
      '--no-commit-id',
      '--name-status',
      '--find-renames',
      ...range,
    ]);
    return parseNameStatus(stdout);
  }

  /** The commit that `revision` names, or null. */
  async resolve(revision: string): Promise<string | null> {
    if (revision.startsWith('-')) return null;
    const { stdout, code } = await this.read(['rev-parse', '--verify', '--quiet', `${revision}^{commit}`], {
      okCodes: [0, 1, 128],
    });
    return code === 0 ? stdout.trim() : null;
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const { code } = await this.read(['merge-base', '--is-ancestor', ancestor, descendant], { okCodes: [0, 1] });
    return code === 0;
  }

  /** Whether any remote branch we know of contains the commit. */
  async isPublished(oid: string): Promise<boolean> {
    const { stdout } = await this.read(['for-each-ref', '--count=1', '--format=x', `--contains=${oid}`, 'refs/remotes']);
    return stdout.trim() !== '';
  }

  /** Files that would conflict in a merge, or null when this Git version can’t tell. */
  async predictConflicts(ours: string, theirs: string): Promise<string[] | null> {
    if (!this.supports(2, 38)) return null;
    const { stdout, code } = await this.read(
      ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs],
      { okCodes: [0, 1, 128] },
    );
    if (code === 128) return null;
    return code === 0 ? [] : [...new Set(stdout.split('\0').slice(1).filter(Boolean))];
  }

  /**
   * What happens when the change from `base` to `theirs` is applied on top of `ours`, or null when
   * this Git version can’t tell.
   */
  async predictPick(
    ours: string,
    theirs: string,
    base: string,
  ): Promise<{ conflicts: string[]; changesNothing: boolean } | null> {
    if (!this.supports(2, 40)) return null;
    const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `--merge-base=${base}`, ours, theirs];
    const [merged, tree] = await Promise.all([
      this.read(args, { okCodes: [0, 1, 128] }),
      this.read(['rev-parse', `${ours}^{tree}`]),
    ]);
    if (merged.code === 128) return null;
    const [result, ...conflicts] = merged.stdout.split('\0').filter(Boolean);
    return {
      conflicts: merged.code === 0 ? [] : [...new Set(conflicts)],
      changesNothing: merged.code === 0 && result === tree.stdout.trim(),
    };
  }

  /** Of these files, the ones that still contain conflict markers. */
  async withConflictMarkers(paths: readonly string[]): Promise<string[]> {
    const checks = await Promise.all(
      paths.map(async (path) => {
        const text = await readFile(join(this.root, path), 'utf8').catch(() => '');
        return /^<{7} /m.test(text) && /^>{7} /m.test(text);
      }),
    );
    return paths.filter((_, index) => checks[index]);
  }

  /** File contents at a revision. An empty revision means the index. */
  async blob(revision: string, path: string): Promise<Buffer> {
    const { stdout } = await this.runner.runBuffer(this.root, ['cat-file', '--filters', `${revision}:${path}`], {
      env: { GIT_OPTIONAL_LOCKS: '0' },
    });
    return stdout;
  }
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
