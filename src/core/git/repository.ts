import { access, lstat, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type {
  CommitDetails,
  CommitSummary,
  FileChange,
  HeadState,
  InProgressKind,
  LogPage,
  Ref,
  SearchKind,
  StashedFile,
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
import { assertSafeRef, mapLimit, pathContaining, resolveContained } from './safePath';
import { readSignature } from './signing';

export const MINIMUM_GIT_VERSION = [2, 25] as const;
/** Looking for text reads every version of every file, which can take long in a big repository. */
const SEARCH_TIMEOUT = 120_000;
const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export function isObjectId(value: string): boolean {
  return OBJECT_ID.test(value);
}

/** Read access to one repository, plus the raw `run` that operations build on. */
export class Repository {
  private marks: { version: string; paths: readonly string[] } | null = null;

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
          message: `GitPlex needs Git ${MINIMUM_GIT_VERSION.join('.')} or newer, and this computer has ${version.join('.')}.`,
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
    const absoluteCommon = /^([a-zA-Z]:)?[\\/]/.test(commonDir) ? commonDir : resolve(path, commonDir);
    return new Repository(runner, root, gitDir, absoluteCommon, version);
  }

  /** The same repository, seen from another one of its folders. */
  at(path: string): Promise<Repository> {
    return Repository.open(this.runner, path);
  }

  get name(): string {
    return basename(this.root);
  }

  run(args: readonly string[], options?: RunOptions): Promise<RunResult> {
    return this.runner.run(this.root, args, options);
  }

  read(args: readonly string[], options?: RunOptions): Promise<RunResult> {
    // With the log.showSignature setting, Git writes about signatures between the lines we parse.
    const [command, ...rest] = args;
    return this.runner.read(this.root, command === 'log' ? ['log', '--no-show-signature', ...rest] : args, options);
  }

  /** The value of a setting, or null. */
  async setting(name: string, ...options: string[]): Promise<string | null> {
    assertSafeRef(name, 'setting');
    const { stdout, code } = await this.read(['config', ...options, '--get', '--', name], { okCodes: [0, 1] });
    return code === 0 ? stdout.replace(/\r?\n$/, '') : null;
  }

  supports(major: number, minor: number): boolean {
    return versionAtLeast(this.gitVersion, major, minor);
  }

  async status(): Promise<ParsedStatus> {
    return parseStatus((await this.read(STATUS_ARGS)).stdout);
  }

  /** Files and whole folders that Git ignores. */
  async ignored(): Promise<string[]> {
    const { stdout } = await this.read(['status', '--porcelain', '-z', '--ignored', '--untracked-files=normal', '--no-renames']);
    return stdout.split('\0').flatMap((entry) => (entry.startsWith('!! ') ? [entry.slice(3)] : []));
  }

  /** Of these files, the ones that Git ignores. Files that it tracks never are. */
  async ignoredAmong(paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const stdin = paths.map((path) => `${path}\0`).join('');
    const { stdout, code } = await this.read(['check-ignore', '-z', '--stdin'], { stdin, okCodes: [0, 1, 128] });
    if (code !== 128) return stdout.split('\0').filter(Boolean);
    // Git gives up on all of them when one is inside a submodule, which has rules of its own, or behind
    // a link. Never give up on the others, because this decides which files are safe to replace.
    if (paths.length === 1) return [];
    const middle = Math.ceil(paths.length / 2);
    // One after the other, so that many of them don’t start hundreds of processes at once.
    const left = await this.ignoredAmong(paths.slice(0, middle));
    const right = await this.ignoredAmong(paths.slice(middle));
    return [...left, ...right];
  }

  /** Tracked files that aren’t on disk, because a sparse checkout leaves them out. */
  async hidden(): Promise<Set<string>> {
    return new Set((await this.sparse()) ? await this.marked() : []);
  }

  /** Tracked files whose changes Git leaves alone. Without a sparse checkout, that’s all the mark says. */
  async kept(): Promise<readonly string[]> {
    const marked = await this.marked();
    return marked.length === 0 || (await this.sparse()) ? [] : marked;
  }

  /** Files that Git doesn’t look at on disk. Every view needs them, so only read them when the index changed. */
  private async marked(): Promise<readonly string[]> {
    const info = await stat(join(this.gitDir, 'index'), { bigint: true }).catch(() => null);
    if (!info) return [];
    const version = `${info.mtimeNs} ${info.size} ${info.ino}`;
    if (this.marks?.version !== version) {
      const { stdout } = await this.read(['ls-files', '-t', '-z']);
      this.marks = { version, paths: stdout.split('\0').flatMap((entry) => (entry.startsWith('S ') ? [entry.slice(2)] : [])) };
    }
    return this.marks.paths;
  }

  /** Whether only some folders are on disk. */
  async sparse(): Promise<boolean> {
    return (await this.hadSparse()) && (await this.setting('core.sparseCheckout', '--type=bool')) === 'true';
  }

  /** Most repositories never had one, and looking for the file is much cheaper than starting Git. */
  private hadSparse(): Promise<boolean> {
    return exists(join(this.gitDir, 'info/sparse-checkout'));
  }

  async refs(): Promise<Ref[]> {
    return (await this.refsAndNotes()).refs;
  }

  /** In one command, with something that changes whenever the notes do, or null without any. */
  async refsAndNotes(): Promise<{ refs: Ref[]; notes: string | null }> {
    const { stdout } = await this.read([
      'for-each-ref',
      `--format=${REF_FORMAT}`,
      'refs/heads',
      'refs/remotes',
      'refs/tags',
      'refs/notes',
    ]);
    const notes = stdout.split('\n').filter((line) => line.startsWith('refs/notes/')).map((line) => line.split('\0')[1]);
    return { refs: parseRefs(stdout), notes: notes.length > 0 ? notes.join(' ') : null };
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
    // Between two commits of a series, only the list of what’s left says so.
    const todo = await readFile(join(this.gitDir, 'sequencer/todo'), 'utf8').catch(() => '');
    if (/^(pick|p) /.test(todo)) return 'cherry-pick';
    return todo.startsWith('revert ') ? 'revert' : null;
  }

  /** Whether commits from a patch are being added. That isn’t something this extension leaves halfway. */
  applying(): Promise<boolean> {
    return exists(join(this.gitDir, 'rebase-apply/applying'));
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
    assertSafeRef(oid, 'stash');
    const [changed, untracked] = await Promise.all([
      this.read(['diff-tree', '-r', '-z', '--name-only', '--no-renames', `${oid}^1`, oid, '--']),
      this.stashedNew(oid),
    ]);
    return [...new Set([...changed.stdout.split('\0').filter(Boolean), ...untracked.paths])];
  }

  /** What a stash changes, and which commit has each file. */
  async stashContents(oid: string): Promise<StashedFile[]> {
    const [changed, untracked] = await Promise.all([this.changedBetween(`${oid}^1`, oid), this.stashedNew(oid)]);
    // A file that was taken out of Git without deleting it is in both.
    const kept = new Set(untracked.paths);
    return [
      ...changed.filter(({ path }) => !kept.has(path)).map((file) => ({ ...file, commit: oid })),
      ...untracked.paths.map((path) => ({ path, kind: 'untracked' as const, commit: untracked.commit! })),
    ];
  }

  /** Files that Git wasn’t tracking are in a commit of their own, the third parent of the stash. */
  async stashedNew(oid: string): Promise<{ commit: string | null; paths: string[] }> {
    assertSafeRef(oid, 'stash');
    const commit = (await this.find(oid))?.parents[2] ?? null;
    if (!commit) return { commit, paths: [] };
    const { stdout } = await this.read(['ls-tree', '-r', '-z', '--name-only', commit, '--']);
    return { commit, paths: stdout.split('\0').filter(Boolean) };
  }

  /** The current branch when its file is damaged, because Git doesn’t even say which one it is then. */
  async damagedBranch(): Promise<string | null> {
    const head = await readFile(join(this.gitDir, 'HEAD'), 'utf8').catch(() => '');
    const branch = /^ref: refs\/heads\/(.+?)\s*$/.exec(head)?.[1];
    if (!branch || branch.split('/').includes('..')) return null;
    // Before its first commit, a branch has no file.
    return access(join(this.commonDir, 'refs/heads', branch)).then(
      () => branch,
      () => null,
    );
  }

  /** Whether older commits weren’t downloaded. */
  async shallow(): Promise<boolean> {
    return (await this.cutOff()).size > 0;
  }

  /** The commits whose parents weren’t downloaded. Git shows them as if they had none. */
  async cutOff(): Promise<Set<string>> {
    const list = await readFile(join(this.commonDir, 'shallow'), 'utf8').catch(() => '');
    return new Set(list.split('\n').filter(isObjectId));
  }

  /** How far a rebase is, or null when Git doesn’t say. */
  async rebaseStep(): Promise<{ current: number; total: number } | null> {
    const read = (name: string) => readFile(join(this.gitDir, name), 'utf8').then(Number, () => 0);
    const [current, total] = await Promise.all([read('rebase-merge/msgnum'), read('rebase-merge/end')]);
    return current > 0 && total > 0 ? { current, total } : null;
  }

  /** The commit a rebase stopped at so that the user can change it, or null. */
  async stoppedAt(): Promise<string | null> {
    const read = (name: string) => readFile(join(this.gitDir, 'rebase-merge', name), 'utf8').catch(() => '');
    const [commit, done] = await Promise.all([read('amend'), read('done')]);
    // Git also writes that file when a commit with a new message has conflicts.
    return /^(?:e|edit) /.test(done.trimEnd().split('\n').at(-1)!) && isObjectId(commit.trim()) ? commit.trim() : null;
  }

  /** Commits that only Git’s log of past positions still knows, newest first. */
  async lostCommits(stashes: readonly string[], limit = 200): Promise<CommitSummary[]> {
    const hasHead = (await this.resolve('HEAD')) !== null;
    const reachable = ['--branches', '--tags', '--remotes', ...(hasHead ? ['HEAD'] : []), ...stashes.map((s) => assertSafeRef(s, 'stash'))];
    const { stdout, code } = await this.read(
      ['log', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit}`, '--reflog', '--not', ...reachable, '--'],
      { okCodes: [0, 128] },
    );
    return code === 0 ? parseLog(stdout) : [];
  }

  /**
   * History of every branch, tag and HEAD, or only of `refs`, children before parents. With `firstParent`,
   * what came in through merges is left out.
   */
  async log(limit: number, { refs, firstParent = false }: { refs?: readonly string[]; firstParent?: boolean } = {}): Promise<LogPage> {
    let tips: string[];
    let stdin: string | undefined;
    if (refs) {
      // Names go on standard input, because hundreds of them don’t fit on a command line. Gone ones are left
      // out here: with none left Git would show HEAD, which wasn’t asked for.
      const listed = await this.read(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']);
      const existing = new Set(listed.stdout.split('\n'));
      const chosen = refs.filter((ref) => existing.has(ref));
      if (chosen.length === 0) return { commits: [], hasMore: false };
      tips = ['--stdin'];
      stdin = chosen.map((ref) => `${ref}\n`).join('');
    } else tips = await this.everywhere();
    const { stdout } = await this.read(
      ['log', '-z', `--format=${LOG_FORMAT}`, '--topo-order', `--max-count=${limit + 1}`, ...(firstParent ? ['--first-parent'] : []), ...tips, '--'],
      { stdin },
    );
    return toPage(parseLog(stdout), limit);
  }

  private async everywhere(): Promise<string[]> {
    const hasHead = (await this.resolve('HEAD')) !== null;
    return ['--branches', '--remotes', '--tags', ...(hasHead ? ['HEAD'] : [])];
  }

  /** Commits from the whole history that match, newest first. */
  async search(kind: SearchKind, query: string, limit: number, signal?: AbortSignal): Promise<LogPage> {
    const everywhere = await this.everywhere();
    const log = async (options: string[], paths: string[] = [], env: Record<string, string> = {}) => {
      const { stdout, code } = await this.read(
        ['log', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit + 1}`, ...options, ...everywhere, '--', ...paths],
        { okCodes: [0, 128], signal, timeoutMs: SEARCH_TIMEOUT, env },
      );
      return code === 0 ? parseLog(stdout) : [];
    };
    switch (kind) {
      case 'message': {
        const matching = (option: string) => log(['--fixed-strings', '--regexp-ignore-case', option]);
        const byId = /^[0-9a-f]{4,64}$/i.test(query) ? this.find(query) : null;
        const found = await Promise.all([matching(`--grep=${query}`), matching(`--author=${query}`), byId]);
        const [messages, authors, commit] = found;
        const all = new Map([...(commit ? [commit] : []), ...messages, ...authors].map((item) => [item.oid, item]));
        return toPage([...all.values()].sort((a, b) => b.date - a.date), limit);
      }
      case 'text':
        if (query === '') return toPage([], limit);
        return toPage(await log([`-S${query}`]), limit);
      case 'file': {
        const path = query.replaceAll('\\', '/').replace(/^\.?\/|\/$/g, '');
        if (path === '') return toPage([], limit);
        // An exact name also finds the time before a file was renamed.
        const exact = await log(['--follow'], [path], { GIT_LITERAL_PATHSPECS: '1' });
        if (exact.length > 0) return toPage(exact, limit);
        return toPage(await log([], [pathContaining(path)]), limit);
      }
    }
  }

  /** Commits selected by `revisions`, newest first, with the total even when the list is cut. */
  async commits(revisions: readonly string[], limit = 20, stdin?: string): Promise<{ items: CommitSummary[]; total: number }> {
    const log = await this.read(['log', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit + 1}`, ...revisions, '--'], { stdin });
    const items = parseLog(log.stdout);
    if (items.length <= limit) return { items, total: items.length };
    const count = await this.read(['rev-list', '--count', ...revisions, '--'], { stdin });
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
    assertSafeRef(ours);
    assertSafeRef(theirs);
    const { stdout } = await this.read(['rev-list', '--left-right', '--count', `${ours}...${theirs}`, '--']);
    const [ahead, behind] = stdout.trim().split('\t');
    return { ahead: Number(ahead), behind: Number(behind) };
  }

  /** Of the commits that only this branch has, how many were on the remote before someone pushed another history. */
  async dropped({ branch, upstream, upstreamGone, ahead, behind, oid }: HeadState, refs: readonly Ref[]): Promise<number> {
    const remote = refs.find((ref) => ref.kind === 'remote' && ref.name === upstream);
    if (!branch || !oid || upstreamGone || ahead === 0 || behind === 0 || !remote) return 0;
    // Looks at where the remote branch was at earlier times.
    const { stdout, code } = await this.read(['merge-base', '--fork-point', remote.fullName, oid], { okCodes: [0, 1, 128] });
    const split = stdout.trim();
    if (code !== 0 || !split) return 0;
    const { stdout: count } = await this.read(['rev-list', '--count', split, `^${remote.oid}`, '--']);
    return Number(count);
  }

  /**
   * Of the commits that only the remote has, how many this branch had before its history changed. Pulling would
   * bring those back. Versions that were taken back, such as a pull that was undone, don’t count, because their
   * commits can be somebody else’s.
   */
  async replaced({ branch, upstream, upstreamGone, behind, oid }: HeadState, refs: readonly Ref[]): Promise<number> {
    const remote = refs.find((ref) => ref.kind !== 'tag' && ref.name === upstream);
    if (!branch || !oid || upstreamGone || behind === 0 || !remote) return 0;
    const log = await this.read(['log', '--walk-reflogs', '--max-count=200', '--format=%H%x00%gs', `refs/heads/${branch}`, '--'], { okCodes: [0, 128] });
    const versions: string[] = [];
    let left = '';
    // Newest first. Each entry says how the branch got there, so it’s also how it left the next one.
    for (const [index, line] of log.stdout.split('\n').filter(Boolean).entries()) {
      const [version = '', how = ''] = line.split('\0');
      if (index > 0 && !/^(?:gitplex: undo |reset: |branch: Reset )/.test(left)) versions.push(version);
      left = how;
    }
    if (log.code !== 0 || versions.length === 0) return 0;
    const stdin = [remote.oid, ...new Set([oid, ...versions])].map((item, index) => `${index === 0 ? '' : '^'}${item}\n`).join('');
    const { stdout } = await this.read(['rev-list', '--count', '--ignore-missing', '--stdin'], { stdin });
    return Math.max(0, behind - Number(stdout));
  }

  async commit(oid: string): Promise<CommitDetails> {
    assertSafeRef(oid, 'commit');
    const { stdout } = await this.read(['log', '-1', '-z', `--format=${LOG_FORMAT}%x00%b`, oid, '--']);
    const fields = stdout.split('\0');
    const [summary] = parseLog(fields.slice(0, 6).join('\0'));
    if (!summary) throw new Error(`Commit ${oid} wasn’t found.`);
    const [files, published, inHead, signature] = await Promise.all([
      this.commitFiles(summary),
      this.isPublished(oid),
      this.isInHead(oid),
      readSignature(this, oid),
    ]);
    return { ...summary, body: (fields[6] ?? '').trim(), files, published, inHead, signature };
  }

  /** The whole message, as it was written. */
  async message(oid: string): Promise<string> {
    assertSafeRef(oid, 'commit');
    const { stdout } = await this.read(['log', '-1', '--format=%B', oid, '--']);
    return stdout.trimEnd();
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
      '--',
    ]);
    return parseNameStatus(stdout);
  }

  /** Files that differ between two commits. */
  async changedBetween(from: string, to: string): Promise<FileChange[]> {
    assertSafeRef(from);
    assertSafeRef(to);
    const { stdout } = await this.read(['diff-tree', '-r', '-z', '--name-status', '--find-renames', from, to, '--']);
    return parseNameStatus(stdout);
  }

  /** The newest commit both have, or null when they share no history. */
  async mergeBase(ours: string, theirs: string): Promise<string | null> {
    assertSafeRef(ours);
    assertSafeRef(theirs);
    const { stdout, code } = await this.read(['merge-base', '--', ours, theirs], { okCodes: [0, 1] });
    return code === 0 ? stdout.trim() : null;
  }

  /** The commit that `revision` names, or null. */
  resolve(revision: string): Promise<string | null> {
    return this.objectAt(`${revision}^{commit}`);
  }

  /** Also for files and folders, as in “main:src”. Says so even when the object itself is gone. */
  async objectAt(revision: string): Promise<string | null> {
    if (revision.startsWith('-') || /[\0\r\n]/.test(revision)) return null;
    const { stdout, code } = await this.read(['rev-parse', '--verify', '--quiet', revision], {
      okCodes: [0, 1, 128],
    });
    return code === 0 ? stdout.trim() : null;
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    assertSafeRef(ancestor);
    assertSafeRef(descendant);
    const { code } = await this.read(['merge-base', '--is-ancestor', '--', ancestor, descendant], { okCodes: [0, 1] });
    return code === 0;
  }

  private async isInHead(oid: string): Promise<boolean> {
    assertSafeRef(oid, 'commit');
    // Fails before the first commit of a new branch without history.
    const { code } = await this.read(['merge-base', '--is-ancestor', '--', oid, 'HEAD'], { okCodes: [0, 1, 128] });
    return code === 0;
  }

  /** Whether any remote branch we know of contains the commit. */
  async isPublished(oid: string): Promise<boolean> {
    assertSafeRef(oid, 'commit');
    const { stdout } = await this.read(['for-each-ref', '--count=1', '--format=x', `--contains=${oid}`, 'refs/remotes']);
    return stdout.trim() !== '';
  }

  /** Files that would conflict in a merge, or null when this Git version can’t tell. */
  async predictConflicts(ours: string, theirs: string): Promise<string[] | null> {
    if (!this.supports(2, 38)) return null;
    assertSafeRef(ours);
    assertSafeRef(theirs);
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
    assertSafeRef(ours);
    assertSafeRef(theirs);
    assertSafeRef(base);
    const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `--merge-base=${base}`, ours, theirs];
    const [merged, tree] = await Promise.all([
      this.read(args, { okCodes: [0, 1, 128] }),
      this.read(['rev-parse', `${ours}^{tree}`]),
    ]);
    if (merged.code === 128) return null;
    const [result, ...conflicts] = merged.stdout.split('\0').filter(Boolean);
    return {
      // Where a folder is in the way of a file, Git adds the commit to the name. That can be one nobody has seen.
      conflicts: merged.code === 0 ? [] : [...new Set(conflicts.map((path) => path.replace(/~[0-9a-f]{40,64}(?:_\d+)?$/, '')))],
      changesNothing: merged.code === 0 && result === tree.stdout.trim(),
    };
  }

  /** Of these files, the ones that still contain conflict markers. */
  async withConflictMarkers(paths: readonly string[]): Promise<string[]> {
    const MAX_MARKER_FILE_BYTES = 50 * 1024 * 1024;
    const checks = await mapLimit(paths, 16, async (path) => {
      const check = await resolveContained(this.root, path, { noFollowLeaf: true });
      if (!check.inside) return false;
      const info = await lstat(check.path).catch(() => null);
      if (!info?.isFile() || info.size > MAX_MARKER_FILE_BYTES) return false;
      const text = await readFile(check.path, 'utf8').catch(() => '');
      return /^<{7} /m.test(text) && /^>{7} /m.test(text);
    });
    return paths.filter((_, index) => checks[index]);
  }

  /** File contents at a revision. An empty revision means the index. */
  blob(revision: string, path: string, options: { filters?: boolean; maxBuffer?: number } = {}): Promise<Buffer> {
    if (revision !== '') assertSafeRef(revision);
    if (path.includes('\0')) throw new Error('Invalid blob path.');
    // With the colon in front, a file name can’t be taken for an option.
    const spec = `${revision}:${path}`;
    const args = options.filters === false ? ['cat-file', 'blob', spec] : ['cat-file', '--filters', spec];
    return this.readBuffer(args, options.maxBuffer ? { maxBuffer: options.maxBuffer } : undefined);
  }

  /** Whether a blob exists at a revision without reading or filtering its contents. */
  async blobExists(revision: string, path: string): Promise<boolean> {
    if (revision !== '') assertSafeRef(revision);
    if (path.includes('\0')) return false;
    const spec = `${revision}:${path}`;
    const { code } = await this.read(['cat-file', '-e', spec], { okCodes: [0, 1, 128] });
    return code === 0;
  }

  /** Output that isn’t necessarily text. */
  async readBuffer(args: readonly string[], options: RunOptions = {}): Promise<Buffer> {
    return (
      await this.runner.runBuffer(this.root, args, {
        ...options,
        env: { GIT_OPTIONAL_LOCKS: '0', ...options.env },
      })
    ).stdout;
  }
}

function toPage(commits: CommitSummary[], limit: number): LogPage {
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
