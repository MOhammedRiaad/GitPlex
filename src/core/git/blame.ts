import { join } from 'node:path';
import type { Blame, BlameBlock, CommitSummary, LineRange, LogPage } from '../../shared/types';
import { GitError } from './errors';
import { type List, readList } from './ignoring';
import { LOG_FORMAT, parseLog } from './parsers';
import type { Repository } from './repository';
import type { RunResult } from './runner';
import { assertSafeRef } from './safePath';

/** Who changed each line of a file, and when. Git calls this blame. */

/** Git follows every line back through the history, which can take long for old files. */
const TIMEOUT = 60_000;
/** More than that is generated, and slow to show. */
const MAX_LINES = 20_000;
const MAX_BLAME_BYTES = 25 * 1024 * 1024;

/** Commits to look past, because they only changed the formatting. GitHub and GitLab use the same name. */
export const SKIP_LIST = '.git-blame-ignore-revs';

export interface SkipList extends List {
  commits: string[];
}

export async function readSkipList(repo: Repository): Promise<SkipList> {
  const list = await readList(repo.root, join(repo.root, SKIP_LIST));
  const lines = (list.content?.toString('utf8') ?? '').split('\n').map((line) => line.replace(/#.*$/, '').trim());
  return { ...list, commits: lines.filter((line) => /^[0-9a-f]{40,64}$/i.test(line)).map((line) => line.toLowerCase()) };
}

/** Git uses the list from its settings by itself, but not the one that only has the usual name. */
async function skipOptions(repo: Repository): Promise<string[] | null> {
  const [{ content, unusable }, { stdout }] = await Promise.all([
    readList(repo.root, join(repo.root, SKIP_LIST)),
    repo.read(['config', '--get-all', 'blame.ignoreRevsFile'], { okCodes: [0, 1] }),
  ]);
  const configured = stdout.split('\n').filter(Boolean);
  if (content && !unusable) return configured.includes(SKIP_LIST) ? [] : [`--ignore-revs-file=${SKIP_LIST}`];
  return configured.length > 0 ? [] : null;
}

const BROKEN_LIST = /invalid object name|could not open object name list/i;

/** An empty name clears the list, also the one from the settings. */
const SKIP_NOTHING = ['--ignore-revs-file='];

/** As the file is on disk, or as it was in `commit`. */
export async function readBlame(repo: Repository, path: string, commit: string | null, skip = true): Promise<Blame> {
  if (commit !== null) assertSafeRef(commit, 'commit');
  const normalized = path.replaceAll('\\', '/');
  const options = await skipOptions(repo);
  const run = (skipping: string[]) =>
    repo.read(['blame', '--porcelain', ...skipping, ...(commit ? [commit] : []), '--', normalized], { okCodes: [0, 128], timeoutMs: TIMEOUT, maxBuffer: MAX_BLAME_BYTES });
  let result: RunResult;
  let broken = false;
  try {
    result = await run(options && skip ? options : SKIP_NOTHING);
    if (result.code !== 0 && options && skip && BROKEN_LIST.test(result.stderr)) {
      broken = true;
      result = await run(SKIP_NOTHING);
    }
  } catch (error) {
    if (error instanceof GitError && error.kind === 'too-large') {
      return unsupported('This file is too large to show.');
    }
    throw error;
  }
  const { stdout, stderr, code } = result;
  if (code !== 0) {
    if (/no such path/i.test(stderr)) return unsupported('This file isn’t in any commit yet, so there’s nobody to show.');
    if (/cannot l?stat/i.test(stderr)) return unsupported('This file isn’t on your disk anymore.');
    // Git reads that one even when it’s told not to use it.
    if (BROKEN_LIST.test(stderr)) return unsupported('Git’s setting blame.ignoreRevsFile names a list of commits that’s missing or can’t be read. Fix that file, or remove the setting.');
    return unsupported('Git can’t say who changed this file.');
  }
  if (/^\t.*\0/m.test(stdout)) return unsupported('This isn’t a text file, so it has no lines to show.');
  const blame = parseBlame(stdout);
  const count = blame.blocks.reduce((sum, block) => sum + block.lines.length, 0);
  if (count === 0) return unsupported('This file is empty.');
  if (count > MAX_LINES) return unsupported(`This file has more than ${MAX_LINES.toLocaleString('en')} lines, which is too many to show.`);
  return { status: 'lines', ...blame, ...(options ? { skips: broken ? ('broken' as const) : skip } : {}) };
}

function unsupported(reason: string): Blame {
  return { status: 'unsupported', reason };
}

type BlameCommit = Omit<CommitSummary, 'parents'>;

/** Parses `git blame --porcelain`. */
export function parseBlame(output: string): { blocks: BlameBlock[]; commits: Record<string, BlameCommit> } {
  const blocks: BlameBlock[] = [];
  const commits = new Map<string, BlameCommit>();
  // Git gives the details of a commit once, and the path again when it differs between lines.
  const versions = new Map<string, { path: string; previous: BlameBlock['previous'] }>();
  let previous: BlameBlock['previous'] = null;
  let oid = '';
  let block: BlameBlock | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('\t')) {
      const version = versions.get(oid);
      if (!block || !version) continue;
      block.original.path = version.path;
      block.previous = version.previous;
      block.lines.push(line.slice(1).replace(/\r$/, ''));
      continue;
    }
    const start = /^([0-9a-f]{40,64}) (\d+) (\d+)( \d+)?$/.exec(line);
    if (start) {
      oid = start[1]!;
      if (!commits.has(oid)) commits.set(oid, { oid, author: '', email: '', date: 0, subject: '' });
      // Only the first line of a block says how many there are.
      if (start[4]) {
        const isCommitted = !/^0+$/.test(oid);
        const original = { path: '', first: Number(start[2]) };
        block = { commit: isCommitted ? oid : null, first: Number(start[3]), lines: [], original, previous: null };
        blocks.push(block);
      }
      continue;
    }
    const space = line.indexOf(' ');
    const [key, value] = space === -1 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
    const commit = commits.get(oid);
    if (!commit) continue;
    if (key === 'author') commit.author = value;
    else if (key === 'author-mail') commit.email = value.replace(/^<|>$/g, '');
    else if (key === 'author-time') commit.date = Number(value);
    else if (key === 'summary') commit.subject = value;
    else if (key === 'previous') {
      const [from, ...path] = value.split(' ');
      previous = { commit: from!, path: unquote(path.join(' ')) };
    } else if (key === 'filename') {
      versions.set(oid, { path: unquote(value), previous });
      previous = null;
    }
  }
  return { blocks, commits: Object.fromEntries([...commits].filter(([id]) => !/^0+$/.test(id))) };
}

/** Git puts unusual names in quotes and writes them as C would, with bytes as octal numbers. */
export function unquote(name: string): string {
  if (!/^".*"$/s.test(name)) return name;
  const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' };
  const bytes: Buffer[] = [];
  for (const [, octal, letter, plain] of name.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gs)) {
    bytes.push(octal ? Buffer.from([parseInt(octal, 8)]) : Buffer.from(letter ? (escapes[letter] ?? letter) : plain!));
  }
  return Buffer.concat(bytes).toString('utf8');
}

/** Commits that changed some lines, newest first. Follows the lines when they move or the file gets another name. */
export async function readLineHistory(repo: Repository, range: LineRange, limit: number): Promise<LogPage> {
  const { path, commit, from, to } = range;
  assertSafeRef(commit, 'commit');
  const normalized = path.replaceAll('\\', '/');
  const { stdout } = await repo.read(
    ['log', '--no-patch', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit + 1}`, `-L${from},${to}:${normalized}`, commit, '--'],
    { timeoutMs: TIMEOUT },
  );
  const commits = parseLog(stdout);
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
}
