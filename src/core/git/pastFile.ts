import type { RepoState, Stash } from '../../shared/types';
import { mapLimit } from './safePath';
import type { Repository } from './repository';

/**
 * Taking a file out of every commit, as if it had never been there. Commits can’t change, so this builds
 * the ones with the file again, and everything after them, and then moves branches and tags over.
 */

/** A branch, a tag, or a checked-out commit without a branch. */
interface Tip {
  /** The full name, or HEAD. */
  name: string;
  oid: string;
  /** The commit it leads to. Another one than `oid` for a tag with a message. */
  commit: string;
}

export interface Rebuild {
  path: string;
  /** Oldest first. */
  commits: { oid: string; parents: string[] }[];
  /** The ones that would have nothing left in them. Whatever builds on them moves to their parent. */
  dropped: ReadonlySet<string>;
  tips: Tip[];
}

/** What a plan to take a file out of the history depends on. */
export interface PastFacts {
  rebuild: Rebuild;
  /** The commits that change the file, newest first. */
  changes: string[];
  folder: boolean;
  /** Names the file had before or after a commit renamed it. */
  otherNames: string[];
  /** Whether a remote branch has it. */
  published: boolean;
  /** Of the file, or in the folder, what Git tracks now. */
  tracked: string[];
  /** What else on this computer has it, and doesn’t change. */
  keepers: { stashes: Stash[]; folders: string[] };
}

const LITERAL = { GIT_LITERAL_PATHSPECS: '1' };
/** Nobody sees this one. Git needs a name while it builds commits. */
export const WORKPLACE = 'refs/worktree/gitplex-rebuild/commits';

const lines = (output: string) => output.split('\n').filter(Boolean);
const list = (names: Iterable<string>) => [...names, ''].join('\n');
const isIn = (path: string) => (name: string) => name === path || name.startsWith(`${path}/`);

export async function readPast(repo: Repository, { head, stashes, worktrees }: Pick<RepoState, 'stashes' | 'worktrees'> & { head: string }, path: string): Promise<PastFacts> {
  const tips = await readTips(repo, head);
  const stdin = list(new Set(tips.map((tip) => tip.commit)));
  // A stash also leads to the commit it was made on, so it holds on to all older ones.
  const has = async (oid: string) => (await repo.read(['rev-list', '--full-history', '--max-count=1', oid, '--', path], { env: LITERAL })).stdout !== '';
  const holding = async <T>(items: readonly T[], oid: (item: T) => string) => {
    const found = await mapLimit(items, 8, (item) => has(oid(item)));
    return items.filter((_, index) => found[index]);
  };
  // A folder with a branch has its commits on that branch. This one is among the tips.
  const loose = worktrees.filter(({ branch, commit, current }) => !branch && commit && !current);
  const [all, touched, published, index, inStashes, inFolders] = await Promise.all([
    repo.read(['rev-list', '--topo-order', '--reverse', '--parents', '--stdin'], { stdin }),
    // Without this, Git leaves out branches that added the file and took it away again.
    repo.read(['rev-list', '--full-history', '--stdin', '--', path], { stdin, env: LITERAL }),
    repo.read(['rev-list', '--full-history', '--max-count=1', '--remotes', '--', path], { env: LITERAL }),
    repo.read(['ls-files', '-z', '--', path], { env: LITERAL }),
    holding(stashes, ({ oid }) => oid),
    holding(loose, ({ commit }) => commit!),
  ]);
  const changes = lines(touched.stdout);
  const { names, renames } = await readChanges(repo, changes);
  const inPath = isIn(path);
  const rebuilt = new Set(changes);
  const commits = lines(all.stdout).flatMap((line) => {
    const [oid = '', ...parents] = line.split(' ');
    if (!rebuilt.has(oid) && !parents.some((parent) => rebuilt.has(parent))) return [];
    rebuilt.add(oid);
    return [{ oid, parents }];
  });
  const tracked = index.stdout.split('\0').filter(Boolean);
  const single = new Set(commits.filter(({ parents }) => parents.length === 1).map(({ oid }) => oid));
  return {
    rebuild: {
      path,
      commits,
      dropped: new Set([...names].filter(([oid, files]) => single.has(oid) && files.every(inPath)).map(([oid]) => oid)),
      tips: tips.filter((tip) => rebuilt.has(tip.commit)),
    },
    changes,
    folder: [...tracked, ...[...names.values()].flat()].some((name) => name.startsWith(`${path}/`)),
    otherNames: [...new Set(renames.filter((pair) => pair.includes(path)).flat())].filter((name) => name !== path),
    published: published.stdout !== '',
    tracked,
    keepers: { stashes: inStashes, folders: inFolders.map(({ name }) => name) },
  };
}

async function readTips(repo: Repository, head: string): Promise<Tip[]> {
  const format = '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)';
  const [refs, branch] = await Promise.all([
    repo.read(['for-each-ref', format, 'refs/heads', 'refs/tags']),
    repo.read(['symbolic-ref', '--quiet', 'HEAD'], { okCodes: [0, 1] }),
  ]);
  const tips = await mapLimit(lines(refs.stdout), 8, async (line): Promise<Tip | null> => {
    const [name = '', oid = '', type, inner = '', innerType, symref] = line.split('\0');
    if (symref) return null;
    if (type === 'commit') return { name, oid, commit: oid };
    if (innerType === 'commit') return { name, oid, commit: inner };
    // A tag of a tag. Others lead to a file or folder, which has no history.
    const commit = innerType === 'tag' ? await repo.resolve(name) : null;
    return commit ? { name, oid, commit } : null;
  });
  return [...(branch.code === 0 ? [] : [{ name: 'HEAD', oid: head, commit: head }]), ...tips.filter((tip) => tip !== null)];
}

/** The files that each of these commits changes. Merges have none. */
async function readChanges(repo: Repository, commits: readonly string[]) {
  const names = new Map<string, string[]>();
  const renames: [string, string][] = [];
  const { stdout } = await repo.read(['diff-tree', '--stdin', '-r', '--root', '--find-renames', '--name-status', '-z'], { stdin: list(commits) });
  const fields = stdout.split('\0');
  let current: string[] = [];
  for (let index = 0; index < fields.length - 1; index++) {
    const field = fields[index]!;
    if (/^[0-9a-f]{40,}$/.test(field)) names.set(field, (current = []));
    else if (/^[RC]/.test(field)) {
      const pair: [string, string] = [fields[++index]!, fields[++index]!];
      renames.push(pair);
      current.push(...pair);
    } else current.push(fields[++index]!);
  }
  return { names, renames };
}

/** The commands that do the work, to show and to run. */
export const rebuildCommands = (repo: { supports(major: number, minor: number): boolean }) => ({
  // Some old commits have dates that Git doesn’t write anymore.
  build: ['fast-import', '--quiet', `--date-format=${repo.supports(2, 28) ? 'raw-permissive' : 'raw'}`],
  untrack: ['update-index', '--force-remove', '-z', '--stdin'],
  move: ['update-ref', '-m', 'gitplex: remove a file from the history', '--stdin', '-z'],
});

/** Builds the commits without the file, checks the result, and moves everything over in one go. */
export async function removeFromHistory(repo: Repository, rebuild: Rebuild, signal?: AbortSignal): Promise<void> {
  const commands = rebuildCommands(repo);
  const { path, tips } = rebuild;
  try {
    const moved = await build(repo, rebuild, commands.build, signal);
    const targets = await mapLimit(tips, 8, async (tip) => (tip.oid === tip.commit ? moved.get(tip.commit)! : rebuildTag(repo, tip.oid, moved)));
    const left = await repo.read(['rev-list', '--full-history', '--max-count=1', '--stdin', '--', path], { stdin: list(new Set(moved.values())), env: LITERAL, signal });
    if (left.stdout !== '') throw new Error('Git couldn’t build the history without this file, so nothing changed.');
    const { stdout: tracked } = await repo.read(['ls-files', '-z', '--', path], { env: LITERAL });
    if (tracked !== '') await repo.run(commands.untrack, { stdin: tracked });
    const updates = tips.map(({ name, oid }, index) => `${name === 'HEAD' ? 'option no-deref\0' : ''}update ${name}\0${targets[index]}\0${oid}\0`);
    await repo.run(commands.move, { stdin: updates.join('') });
  } finally {
    await repo.run(['update-ref', '-d', WORKPLACE]).catch(() => undefined);
  }
}

/** Returns the new commit for each one that a branch or tag leads to. */
async function build(repo: Repository, { path, commits, dropped, tips }: Rebuild, command: string[], signal?: AbortSignal): Promise<Map<string, string>> {
  const kept = commits.filter(({ oid }) => !dropped.has(oid));
  const raw = await readObjects(repo, 'commit', kept.map(({ oid }) => oid), signal);
  // What takes the place of each commit: one of the new ones by its number, or an old one that stays.
  const now = new Map<string, string>();
  const out: string[] = [];
  let number = 0;
  for (const { oid, parents } of commits) {
    const newParents = [...new Set(parents.map((parent) => now.get(parent) ?? parent))];
    if (dropped.has(oid)) {
      now.set(oid, newParents[0]!);
      continue;
    }
    const { header, message } = splitObject(raw.get(oid)!);
    const [author, committer, encoding] = ['author', 'committer', 'encoding'].map((name) => header.find((line) => line.startsWith(`${name} `)));
    const tree = header[0]!.slice('tree '.length);
    now.set(oid, `:${++number}`);
    out.push(
      ...(newParents.length === 0 ? [`reset ${WORKPLACE}\n`] : []),
      `commit ${WORKPLACE}\nmark :${number}\n${author}\n${committer}\n${encoding ? `${encoding}\n` : ''}data ${message.length}\n${message}\n`,
      ...newParents.map((parent, index) => `${index === 0 ? 'from' : 'merge'} ${parent}\n`),
      // Everything the commit had, and then without the file.
      `M 040000 ${tree} ""\nD ${quotePath(path)}\n\n`,
    );
  }
  const needed = [...new Set(tips.map((tip) => tip.commit))];
  const marks = needed.filter((oid) => now.get(oid)!.startsWith(':'));
  out.push(...marks.map((oid) => `get-mark ${now.get(oid)}\n`), 'done\n');
  const { stdout } = await repo.run([...command, '--done'], { stdin: Buffer.from(out.join(''), 'latin1'), signal });
  const built = lines(stdout);
  if (built.length !== marks.length) throw new Error('Git didn’t finish building the history, so nothing changed.');
  const results = new Map(marks.map((oid, index) => [oid, built[index]!]));
  return new Map(needed.map((oid) => [oid, results.get(oid) ?? now.get(oid)!]));
}

/** Writes the same tag for the new commit. A signature wouldn’t fit anymore, so it goes. */
async function rebuildTag(repo: Repository, oid: string, moved: ReadonlyMap<string, string>): Promise<string> {
  const { header, message } = splitObject((await readObjects(repo, 'tag', [oid])).get(oid)!);
  const target = header[0]!.slice('object '.length);
  const next = header[1] === 'type tag' ? await rebuildTag(repo, target, moved) : moved.get(target)!;
  const unsigned = message.replace(/^-----BEGIN (?:PGP|SSH) (?:SIGNATURE|MESSAGE)-----[^]*$|^-----BEGIN SIGNED MESSAGE-----[^]*$/m, '');
  const stdin = Buffer.from(`${[`object ${next}`, ...header.slice(1)].join('\n')}\n\n${unsigned}`, 'latin1');
  return (await repo.run(['hash-object', '-t', 'tag', '-w', '--stdin'], { stdin })).stdout.trim();
}

/** Objects as Git stores them, with one character per byte, because they can have any encoding. */
export async function readObjects(repo: Repository, type: 'commit' | 'tag' | 'blob', oids: readonly string[], signal?: AbortSignal): Promise<Map<string, string>> {
  const text = (await repo.readBuffer(['cat-file', '--batch'], { stdin: list(oids), signal })).toString('latin1');
  const objects = new Map<string, string>();
  let at = 0;
  for (const oid of oids) {
    const end = text.indexOf('\n', at);
    const [found, kind, size] = text.slice(at, end).split(' ');
    if (found !== oid || kind !== type) throw new Error(`Git couldn’t read ${oid.slice(0, 7)}, so nothing changed.`);
    objects.set(oid, text.slice(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return objects;
}

export function splitObject(raw: string): { header: string[]; message: string } {
  const end = raw.indexOf('\n\n');
  if (end === -1) return { header: raw.trimEnd().split('\n'), message: '' };
  return { header: raw.slice(0, end).split('\n'), message: raw.slice(end + 2) };
}

/** The way that `git fast-import` takes any name. Its bytes go out as latin1, like everything else there. */
export function quotePath(path: string): string {
  return `"${Buffer.from(path, 'utf8').toString('latin1').replace(/["\\]/g, '\\$&').replaceAll('\n', '\\n')}"`;
}
