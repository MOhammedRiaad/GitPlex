import type { CommitSummary, Rewrite, RewritePair, RewritePart } from '../../shared/types';
import { GitError } from './errors';
import { findMain } from './finishedBranches';
import { parseRawDiff, type TreeChange } from './parsers';
import type { Repository } from './repository';
import { mapLimit } from './safePath';

/** Which commit became which one, after a rebase or when somebody pushed a new version. */

/** Git compares every commit with every other one. */
const MAX_COMMITS = 200;
const MAX_LINES = 200;
const MAX_LINE = 400;
/** Commits to pair by their title, each with a command of its own. */
const MAX_BY_TITLE = 20;
const MAX_OUTPUT = 32 * 1024 * 1024;

/** Whatever the settings are here, the output has to be the one that gets read below. */
const SETTINGS = ['-c', 'core.quotePath=false', '-c', 'log.showSignature=false', '-c', 'diff.suppressBlankEmpty=false', '-c', 'diff.submodule=short'];
// With every line around a change, the name of its file is always there too. Git cuts it off elsewhere.
const FORMAT = ['--no-color', '--no-ext-diff', '--no-notes', '-U1000000'];

interface RawPair {
  /** Start of the ID, because Git before 2.31 always shortens it. */
  before: string | null;
  after: string | null;
  lines: string[];
}

/** Reads what `git range-diff` prints. */
export function parseRangeDiff(output: string): RawPair[] {
  const pairs: RawPair[] = [];
  for (const line of output.split('\n')) {
    // What’s different in a pair is always four spaces in.
    const header = /^ {0,3}(?:-|\d+): +(-+|[0-9a-f]+) [=!<>] +(?:-|\d+): +(-+|[0-9a-f]+)(?: |$)/.exec(line);
    if (header) {
      const [before, after] = [header[1]!, header[2]!].map((oid) => (oid.startsWith('-') ? null : oid));
      pairs.push({ before: before!, after: after!, lines: [] });
    } else if (line.startsWith('    ')) pairs.at(-1)?.lines.push(line.slice(4).replace(/\r$/, ''));
  }
  return pairs;
}

type Side = RewritePart['lines'][number]['side'];
const SIDES: readonly Side[] = ['before', 'after'];
const NOTES: Readonly<Record<string, string>> = { new: 'creates this file', deleted: 'deletes this file' };

/**
 * What two versions of a commit do differently. Git shows a comparison of two comparisons, with a sign for each,
 * which few can read. This keeps the lines that only one of them adds or removes, and leaves out what’s around them.
 */
export function readParts(lines: readonly string[]): RewritePart[] {
  const parts = new Map<string | null, RewritePart>();
  // Each version has its own order of files, and the lines of one can stand between those of the other.
  const paths: Record<Side, string | null> = { before: null, after: null };
  const files = new Map<string, Set<Side>>();
  const add = (side: Side, text: string, path = paths[side]) => {
    const part = parts.get(path) ?? { path, lines: [], more: 0, binary: false };
    parts.set(path, part);
    if (part.lines.length < MAX_LINES) part.lines.push({ side, text: text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text });
    else part.more++;
  };
  for (const line of lines) {
    if (line.startsWith('@@')) continue;
    const side: Side | null = line.startsWith('-') ? 'before' : line.startsWith('+') ? 'after' : null;
    const text = line.slice(1);
    const section = /^ ## (.*) ##$/.exec(text);
    if (section) {
      const name = section[1]!;
      const note = / \((new|deleted|mode change \d+ => \d+)\)$/.exec(name);
      const path = name === 'Metadata' || name === 'Commit message' ? null : name.slice(0, note?.index).replace(' => ', ' → ');
      for (const one of side ? [side] : SIDES) {
        paths[one] = path;
        if (path !== null) files.set(path, (files.get(path) ?? new Set()).add(one));
      }
      if (side && note) add(side, NOTES[note[1]!] ?? 'changes whether this file can be run');
      continue;
    }
    if (!side) continue;
    // The message is another four spaces in, and lines of files have a second sign.
    if (paths[side] === null) {
      if (text.trim()) add(side, text.replace(/^ {4}/, ''));
    } else if (/^[-+\\]/.test(text)) add(side, text);
  }
  // The same lines can change in another file. Then only the names of the files are different.
  for (const [path, sides] of files) {
    if (sides.size === 1 && !parts.has(path)) for (const side of sides) add(side, path.includes(' → ') ? 'renames this file' : 'changes this file', path);
  }
  return [...parts.values()];
}

type Contents = Map<string, TreeChange & { binary: boolean }>;

/** What each commit makes of its files. Git doesn’t look at that for pictures and the like, and calls them the same. */
async function readContents(repo: Repository, commits: readonly string[]): Promise<Map<string, Contents>> {
  const args = ['diff-tree', '--stdin', '-r', '-z', '--root', '--raw', '--numstat', '--no-renames', '--no-abbrev'];
  const { stdout } = await repo.read(args, { stdin: commits.map((oid) => `${oid}\n`).join('') });
  const contents = new Map<string, Contents>();
  let files: Contents = new Map();
  const fields = stdout.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!.replace(/^\n/, '');
    if (field.startsWith(':')) {
      const [change] = parseRawDiff(`${field}\0${fields[++i]!}\0`);
      files.set(change!.path, { ...change!, binary: false });
    } else if (/^[0-9a-f]{40,64}$/.test(field)) contents.set(field, (files = new Map()));
    else if (field.startsWith('-\t-\t')) {
      const file = files.get(field.slice(4));
      if (file) file.binary = true;
    }
  }
  return contents;
}

function addContents(parts: RewritePart[], before: Contents | undefined, after: Contents | undefined): RewritePart[] {
  const result = [...parts];
  for (const [path, mine] of before ?? []) {
    const theirs = after?.get(path);
    if (!theirs || result.some((part) => part.path === path)) continue;
    const setsMode = mine.mode !== mine.oldMode || theirs.mode !== theirs.oldMode;
    if ((mine.binary || theirs.binary) && mine.oid !== theirs.oid) result.push({ path, lines: [], more: 0, binary: true });
    else if (setsMode && mine.mode !== theirs.mode) {
      const says = (mode: string) => (mode === '100755' ? 'this file can be run' : mode === '120000' ? 'this is a link' : 'this file can’t be run');
      result.push({ path, more: 0, binary: false, lines: [{ side: 'before', text: says(mine.mode) }, { side: 'after', text: says(theirs.mode) }] });
    }
  }
  return result;
}

/** The commits of one side, without those that the other one or the main branch has. */
async function readSide(repo: Repository, side: string, other: string, common: string | null, tips: readonly string[]) {
  let base: string | null = null;
  for (const tip of tips) {
    const split = await repo.mergeBase(side, tip);
    if (!split || split === common || (common && !(await repo.isAncestor(common, split)))) continue;
    if (!base || (await repo.isAncestor(base, split))) base = split;
  }
  const start = base ?? other;
  const [{ items, total }, all] = await Promise.all([
    repo.commits([side, `^${start}`], MAX_COMMITS),
    base ? repo.distance(side, other).then(({ ahead }) => ahead) : null,
  ]);
  return { range: `${start}..${side}`, items, total, fromMain: all === null ? 0 : Math.max(0, all - total) };
}

export async function readRewrite(repo: Repository, versions: { left: string; right: string }): Promise<Rewrite> {
  const [left, right] = await Promise.all([versions.left, versions.right].map((name) => repo.find(name)));
  if (!left || !right) throw new Error('One of these versions doesn’t exist anymore. Choose another one.');
  const [common, refs, { head }] = await Promise.all([repo.mergeBase(left.oid, right.oid), repo.refs(), repo.status()]);
  const main = await findMain(repo, refs, head.branch);
  const holds = await Promise.all(main.tips.map(async (tip) => (await repo.isAncestor(left.oid, tip)) || (await repo.isAncestor(right.oid, tip))));
  // When it’s the main branch that got another version, its commits are what this is about.
  const tips = holds.includes(true) ? [] : main.tips;
  const [before, after] = await Promise.all([
    readSide(repo, left.oid, right.oid, common, tips),
    readSide(repo, right.oid, left.oid, common, tips),
  ]);
  const about = {
    merges: [...before.items, ...after.items].some(({ parents }) => parents.length > 1),
    main: main.name !== null && after.fromMain > 0 ? { name: main.name, commits: after.fromMain } : null,
  };
  const most = Math.max(before.total, after.total);
  if (most > MAX_COMMITS) return { pairs: [], tooMany: most, ...about };

  const commits = [...before.items, ...after.items].filter(({ parents }) => parents.length < 2);
  const find = (start: string | null) => (start === null ? null : (commits.find(({ oid }) => oid.startsWith(start)) ?? null));
  const compare = async (ranges: string[], options: string[] = []) => {
    try {
      const { stdout } = await repo.read([...SETTINGS, 'range-diff', ...FORMAT, ...options, ...ranges], { maxBuffer: MAX_OUTPUT });
      return parseRangeDiff(stdout);
    } catch (error) {
      if (error instanceof GitError && error.kind === 'too-large') throw new Error('These commits are too large to compare one by one.', { cause: error });
      throw error;
    }
  };
  const [raw, contents] = await Promise.all([
    before.total === 0 && after.total === 0 ? [] : compare([before.range, after.range]),
    readContents(repo, commits.map(({ oid }) => oid)),
  ]);
  const paired = await pairByTitle(
    raw.map((pair) => ({ before: find(pair.before), after: find(pair.after), lines: pair.lines })),
    async (one, two) => (await compare([`${one.parents[0]}..${one.oid}`, `${two.parents[0]}..${two.oid}`], ['--creation-factor=10000'])).find((pair) => pair.before && pair.after)?.lines ?? null,
  );
  const pairs = paired.map(({ before: old, after: now, lines }): RewritePair => {
    if (!old || !now) return { kind: old ? 'gone' : 'added', before: old, after: now, parts: [] };
    const parts = addContents(readParts(lines), contents.get(old.oid), contents.get(now.oid));
    return { kind: parts.length > 0 ? 'changed' : lines.length > 0 ? 'around' : 'same', before: old, after: now, parts };
  });
  return { pairs: pairs.reverse(), tooMany: null, ...about };
}

interface Pair {
  before: CommitSummary | null;
  after: CommitSummary | null;
  lines: string[];
}

/** Git gives up on commits that are mostly different. With the same title and author, they’re still the same one. */
async function pairByTitle(pairs: Pair[], compare: (before: CommitSummary, after: CommitSummary) => Promise<string[] | null>): Promise<Pair[]> {
  const key = (commit: CommitSummary) => JSON.stringify([commit.subject, commit.email]);
  const single = (side: 'before' | 'after') => {
    const found = new Map<string, CommitSummary | null>();
    for (const pair of pairs) {
      const commit = pair[side];
      if (commit && (!pair.before || !pair.after)) found.set(key(commit), found.has(key(commit)) ? null : commit);
    }
    return found;
  };
  const [gone, added] = [single('before'), single('after')];
  const matches = [...gone].flatMap(([name, before]) => {
    const after = added.get(name);
    return before && after && before.parents[0] && after.parents[0] ? [{ before, after }] : [];
  });
  const found = await mapLimit(matches.slice(0, MAX_BY_TITLE), 4, async ({ before, after }): Promise<Pair[]> => {
    const lines = await compare(before, after);
    return lines ? [{ before, after, lines }] : [];
  });
  const known = found.flat();
  return pairs.flatMap((pair) => {
    if (pair.before && pair.after) return [pair];
    if (pair.before) return known.some(({ before }) => before === pair.before) ? [] : [pair];
    return [known.find(({ after }) => after === pair.after) ?? pair];
  });
}
