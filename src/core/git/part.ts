import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileChange, RepoState } from '../../shared/types';
import { runInternal, withTemporaryIndex } from '../undo/moment';
import { GitError } from './errors';
import { parseRawDiff } from './parsers';
import type { Repository } from './repository';
import { mapLimit } from './safePath';
import { ABSENT, SUBMODULE } from './trees';

/** What some files of a commit would change here. */

const MAX_SIZE = 50 * 1024 * 1024;

export interface PartFacts {
  /** Changes with the content. */
  id: string;
  /** The changes, as Git takes them. */
  patch: Buffer;
  tooLarge: boolean;
  /** The chosen files that aren’t in the commit. */
  unknown: string[];
  /** The chosen files that already are as they would be afterwards. */
  present: string[];
  /** Every path that the other ones touch. */
  paths: string[];
  /** Repositories of their own among them. */
  nested: string[];
  /** Uncommitted changes in them. */
  edited: string[];
  /** Files on disk that nobody added, where one of them goes. */
  inTheWay: string[];
  conflicts: string[];
  /** Files too different to even settle conflicts in. Git then changes none of them. */
  stuck: string[];
}

const pathsOf = ({ path, origPath, kind }: FileChange) => (origPath && kind === 'renamed' ? [origPath, path] : [path]);

/** The arguments that name what a commit changed. A merge is compared with its first parent. */
export function changeArguments(commit: string, parent: string | undefined, reverse: boolean): string[] {
  return [...(reverse ? ['-R'] : []), ...(parent ? [parent, commit] : ['--root', '--no-commit-id', commit])];
}

/** The command for the changes in these files, which `git apply` reads. */
export function partCommand(commit: string, parent: string | undefined, reverse: boolean, paths: readonly string[]): string[] {
  return ['diff-tree', '-p', '--binary', '--find-renames', ...changeArguments(commit, parent, reverse), '--', ...paths];
}

export const APPLY_PART = ['apply', '--3way', '--whitespace=nowarn', '-'];

export async function readPart(
  repo: Repository,
  state: RepoState,
  request: { commit: string; parent: string | undefined; files: readonly FileChange[]; chosen: readonly string[]; reverse: boolean },
): Promise<PartFacts> {
  const { commit, parent, files, reverse } = request;
  const wanted = new Set(request.chosen);
  const known = new Set(files.map(({ path }) => path));
  const range = changeArguments(commit, parent, reverse);
  const facts: PartFacts = {
    id: '',
    patch: Buffer.alloc(0),
    tooLarge: false,
    unknown: [...wanted].filter((path) => !known.has(path)),
    present: [],
    paths: [],
    nested: [],
    edited: [],
    inTheWay: [],
    conflicts: [],
    stuck: [],
  };
  const [raw, index] = await Promise.all([
    repo.read(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', ...range, '--']),
    repo.read(['ls-files', '--stage', '-z']),
  ]);
  const goals = new Map(parseRawDiff(raw.stdout).map((change) => [change.path, change]));
  const now = new Map(index.stdout.split('\0').filter(Boolean).map((entry) => {
    const [mode, oid] = entry.split(' ') as [string, string];
    return [entry.slice(entry.indexOf('\t') + 1), `${mode} ${oid}`] as const;
  }));
  const isThere = (path: string) => {
    const goal = goals.get(path);
    return !goal || (goal.mode === ABSENT ? !now.has(path) : now.get(path) === `${goal.mode} ${goal.oid}`);
  };
  const chosen = files.filter(({ path }) => wanted.has(path));
  const open = chosen.filter((file) => !pathsOf(file).every(isThere));
  facts.present = chosen.filter((file) => !open.includes(file)).map(({ path }) => path);
  facts.paths = [...new Set(open.flatMap(pathsOf))];
  const touched = new Set(facts.paths);
  facts.nested = facts.paths.filter((path) => [goals.get(path)?.mode, goals.get(path)?.oldMode].includes(SUBMODULE));
  facts.edited = state.unstaged.filter(({ path, kind }) => kind !== 'untracked' && touched.has(path)).map(({ path }) => path);
  if (facts.paths.length === 0 || facts.nested.length > 0 || facts.edited.length > 0 || state.conflicted.length > 0) return facts;

  const command = partCommand(commit, parent, reverse, facts.paths);
  // The user’s own settings for showing changes would make a patch that Git can’t read again.
  const format = ['--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'];
  try {
    facts.patch = await repo.readBuffer([command[0]!, ...format, ...command.slice(1)], { maxBuffer: MAX_SIZE });
  } catch (error) {
    if (error instanceof GitError && error.kind === 'too-large') return { ...facts, tooLarge: true };
    throw error;
  }
  facts.id = createHash('sha256').update(facts.patch).digest('hex').slice(0, 16);
  const leaving = new Set(facts.paths.filter((path) => goals.get(path)?.mode === ABSENT));
  const fresh = facts.paths.filter((path) => !leaving.has(path) && !now.has(path));
  const taken = [...new Set((await mapLimit(fresh, 32, (path) => whatIsAt(repo.root, path, leaving))).filter((path) => path !== null))];
  if (taken.length > 0) {
    const tracked = (path: string) => now.has(path) || [...now.keys()].some((other) => other.startsWith(`${path}/`));
    return { ...facts, stuck: taken.filter(tracked), inTheWay: taken.filter((path) => !tracked(path)) };
  }
  return { ...facts, ...(await tryOut(repo, facts)) };
}

/**
 * What’s on disk where a new file goes, or null. Git only finds out about some of these after it changed
 * other files. The ones that go away don’t count.
 */
async function whatIsAt(root: string, path: string, leaving: ReadonlySet<string>): Promise<string | null> {
  for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
    const folder = path.slice(0, end);
    const info = await lstat(join(root, folder)).catch(() => null);
    if (!info) return null;
    if (!info.isDirectory()) return leaving.has(folder) ? null : folder;
  }
  const info = await lstat(join(root, path)).catch(() => null);
  if (!info) return null;
  if (!info.isDirectory()) return leaving.has(path) ? null : path;
  const inside = await readdir(join(root, path), { recursive: true, withFileTypes: true });
  const files = inside.filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name).slice(join(root, '/').length).replaceAll('\\', '/'));
  return files.length > 0 && files.every((file) => leaving.has(file)) ? null : path;
}

/** Lets Git say what would happen, without changing anything. */
async function tryOut(repo: Repository, { patch, paths }: PartFacts): Promise<Pick<PartFacts, 'conflicts' | 'stuck'>> {
  const { code, stderr } = await withTemporaryIndex(repo, async (env) => {
    // Without this, Git takes files for edited that were only saved again.
    await runInternal(repo, ['update-index', '-q', '--refresh'], { env, okCodes: [0, 1] });
    return runInternal(repo, ['apply', '--check', ...APPLY_PART.slice(1)], { env, stdin: patch, okCodes: [0, 1, 128] });
  });
  const named = (pattern: RegExp) => {
    const found = new Set([...stderr.matchAll(pattern)].map((match) => match[1]!));
    return paths.filter((path) => found.has(path));
  };
  const conflicts = named(/^Applied patch to '(.+)' with conflicts\.$/gm);
  const stuck = named(/^error: (.+): [^:]+$/gm);
  return { conflicts, stuck: code === 0 ? [] : stuck.length > 0 ? stuck : [...paths] };
}
