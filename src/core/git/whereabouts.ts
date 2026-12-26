import type { CommitSummary, Ref, Whereabouts, WhereaboutsBranch } from '../../shared/types';
import { findMain } from './finishedBranches';
import type { Repository } from './repository';
import { assertSafeRef, mapLimit } from './safePath';

/** Which branches and versions have a commit, also when they have a copy of it, or took it back again. */

/** With more files, only commits that say so count as copies. */
const MAX_FILES = 300;
const MAX_CANDIDATES = 5000;
const MAX_COMPARED = 200;
const MAX_COPIES = 20;
/** A revert can be reverted, and so on. */
const MAX_DEPTH = 6;
const MAX_OUTPUT = 32 * 1024 * 1024;

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

interface Mention {
  oid: string;
  kind: 'revert' | 'copy';
}

/** What the message of a commit says about another one, in the words Git uses for it. */
export function readMention(message: string, about: string): Mention['kind'] | null {
  if (message.includes(`This reverts commit ${about}`)) return 'revert';
  return message.includes(`(cherry picked from commit ${about}`) ? 'copy' : null;
}

/**
 * What each commit does to its files, without where in the file that is. Two commits with the same text do the same.
 * Reads the output of `git diff-tree --stdin -p`.
 */
export function readChanges(output: string, commits: ReadonlySet<string>): Map<string, string> {
  const changes = new Map<string, string[]>();
  let lines: string[] = [];
  for (const line of output.split('\n')) {
    if (COMMIT.test(line) && commits.has(line)) changes.set(line, (lines = []));
    else if (line.startsWith('@@ ')) lines.push('@@');
    else if (!/^index [0-9a-f]+\.\.[0-9a-f]+/.test(line)) lines.push(line);
  }
  return new Map([...changes].map(([oid, text]) => [oid, text.join('\n').trimEnd()]));
}

class Search {
  constructor(
    private readonly repo: Repository,
    private readonly refs: readonly Ref[],
  ) {}

  /** Full names of the branches and tags that have this very commit. */
  async holders(oid: string): Promise<Set<string>> {
    assertSafeRef(oid, 'commit');
    const { stdout } = await this.repo.read(['for-each-ref', '--format=%(refname)', `--contains=${oid}`, 'refs/heads', 'refs/remotes', 'refs/tags']);
    return new Set(stdout.split('\n').filter(Boolean));
  }

  /** Newer commits that say they revert this one, or that they’re a copy of it. */
  private async mentions(oid: string): Promise<Mention[]> {
    const { stdout } = await this.repo.read(
      ['log', '-z', '--format=%H%x00%B', '--fixed-strings', `--grep=${oid}`, '--branches', '--remotes', '--tags', `^${oid}`, '--'],
    );
    const fields = stdout.split('\0');
    const found: Mention[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const kind = readMention(fields[i + 1]!, oid);
      if (kind) found.push({ oid: fields[i]!, kind });
    }
    return found;
  }

  /**
   * Branches and tags with this commit that didn’t take it back, and those that did, with the commit that did it.
   * Taking back the revert counts too.
   */
  async effective(oid: string, depth = 0): Promise<{ has: Set<string>; undone: Map<string, string>; copies: string[] }> {
    const [holders, mentions] = await Promise.all([this.holders(oid), this.mentions(oid)]);
    const undone = new Map<string, string>();
    if (depth < MAX_DEPTH) {
      for (const { oid: revert } of mentions.filter(({ kind }) => kind === 'revert').slice(0, MAX_COPIES)) {
        const { has } = await this.effective(revert, depth + 1);
        for (const name of has) if (holders.has(name) && !undone.has(name)) undone.set(name, revert);
      }
    }
    return {
      has: new Set([...holders].filter((name) => !undone.has(name))),
      undone,
      copies: mentions.filter(({ kind }) => kind === 'copy').map(({ oid: copy }) => copy),
    };
  }

  /** Commits that do exactly the same as this one, on branches and tags that don’t have it. */
  async sameChange(commit: CommitSummary, without: readonly Ref[]): Promise<string[]> {
    if (commit.parents.length > 1 || without.length === 0) return [];
    const files = (await this.files([commit.oid])).get(commit.oid) ?? [];
    if (files.length === 0 || files.length > MAX_FILES || files.some((path) => path.includes('\n'))) return [];
    const tips = [...new Set(without.map(({ oid }) => oid))];
    const { stdout } = await this.repo.read(['rev-list', '--no-merges', '--full-history', `--max-count=${MAX_CANDIDATES}`, '--stdin'], {
      stdin: [...tips, `^${commit.oid}`, '--', ...files].map((line) => `${line}\n`).join(''),
      env: { GIT_LITERAL_PATHSPECS: '1' },
    });
    const wanted = files.join('\0');
    const touched = await this.files(stdout.split('\n').filter(Boolean));
    const similar = [...touched].filter(([, paths]) => paths.join('\0') === wanted).map(([oid]) => oid).slice(0, MAX_COMPARED);
    if (similar.length === 0) return [];
    const changes = await this.changes([commit.oid, ...similar]);
    const mine = changes.get(commit.oid);
    return mine ? similar.filter((oid) => changes.get(oid) === mine) : [];
  }

  /** The files each commit changes, in Git’s order. */
  private async files(commits: readonly string[]): Promise<Map<string, string[]>> {
    if (commits.length === 0) return new Map();
    const { stdout } = await this.repo.read(['diff-tree', '--stdin', '-r', '-z', '--root', '--name-only', '--no-renames'], {
      stdin: commits.map((oid) => `${oid}\n`).join(''),
      maxBuffer: MAX_OUTPUT,
    });
    const known = new Set(commits);
    const files = new Map<string, string[]>();
    let paths: string[] = [];
    for (const field of stdout.split('\0')) {
      if (known.has(field)) files.set(field, (paths = []));
      else if (field) paths.push(field);
    }
    return files;
  }

  private async changes(commits: readonly string[]): Promise<Map<string, string>> {
    const args = ['diff-tree', '--stdin', '-r', '--root', '-p', '--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv'];
    const { stdout } = await this.repo.read(args, { stdin: commits.map((oid) => `${oid}\n`).join(''), maxBuffer: MAX_OUTPUT });
    return readChanges(stdout, new Set(commits));
  }

  /** Where every copy went. A copy can be taken back too. */
  async copies(oids: readonly string[]): Promise<Map<string, string>> {
    const places = new Map<string, string>();
    const found = await mapLimit([...new Set(oids)].slice(0, MAX_COPIES), 4, async (oid) => ({ oid, ...(await this.effective(oid)) }));
    for (const { oid, has } of found) for (const name of has) if (!places.has(name)) places.set(name, oid);
    return places;
  }

  /** Versions by the age of what’s in them, because a tag can be made long after its commit. */
  async versions(names: ReadonlySet<string>): Promise<string[]> {
    if (names.size === 0) return [];
    const { stdout } = await this.repo.read([
      'for-each-ref',
      '--sort=version:refname',
      '--format=%(refname)%00%(committerdate:unix)%00%(*committerdate:unix)',
      'refs/tags',
    ]);
    const tags = stdout.split('\n').filter(Boolean).map((line) => line.split('\0') as [string, string, string]);
    return tags
      .filter(([name]) => names.has(name))
      .map(([name, date, tagged]) => ({ name: name.slice('refs/tags/'.length), date: Number(tagged || date) }))
      .sort((a, b) => a.date - b.date)
      .map(({ name }) => name);
  }

  without(...places: { has(name: string): boolean }[]): Ref[] {
    return this.refs.filter(({ fullName }) => !places.some((place) => place.has(fullName)));
  }
}

export async function readWhereabouts(repo: Repository, oid: string): Promise<Whereabouts> {
  const [commit, refs, { head }] = await Promise.all([repo.find(oid), repo.refs(), repo.status()]);
  if (!commit) throw new Error('This commit doesn’t exist anymore.');
  const search = new Search(repo, refs);
  const [{ has, undone, copies: named }, main, message] = await Promise.all([
    search.effective(oid),
    findMain(repo, refs, head.branch),
    repo.read(['log', '-1', '--format=%B', oid, '--']),
  ]);
  // The other way round: this one can be the copy.
  const original = /\(cherry picked from commit ([0-9a-f]{40,64})/.exec(message.stdout)?.[1];
  const source = original ? await repo.find(original) : null;
  const same = await search.sameChange(commit, search.without(has));
  const copies = await search.copies([...named, ...(source ? [source.oid] : []), ...same].filter((copy) => copy !== oid));

  const local = refs.find((ref) => ref.kind === 'local' && ref.name === main.name);
  const isMain = (ref: Ref) => ref === local || (ref.kind === 'remote' && (local?.upstream ? ref.name === local.upstream : ref.name.replace(/^[^/]+\//, '') === main.name));
  const branches = refs
    .filter((ref) => ref.kind !== 'tag')
    .map((ref): WhereaboutsBranch => {
      const name = ref.fullName;
      const state = has.has(name) ? 'has' : copies.has(name) ? 'copy' : undone.has(name) ? 'undone' : 'no';
      const other = state === 'copy' ? copies.get(name)! : state === 'undone' ? undone.get(name)! : null;
      return { name: ref.name, kind: ref.kind as 'local' | 'remote', state, commit: other, main: isMain(ref), current: ref.kind === 'local' && ref.name === head.branch };
    });
  const rank = (branch: WhereaboutsBranch) => (branch.main ? 0 : branch.current ? 1 : branch.kind === 'local' ? 2 : 3);
  branches.sort((a, b) => rank(a) - rank(b));
  return {
    branches,
    versions: await search.versions(new Set([...has, ...copies.keys()])),
    tags: refs.filter(({ kind }) => kind === 'tag').length,
  };
}
