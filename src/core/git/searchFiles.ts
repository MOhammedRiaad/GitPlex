import type { FileMatches, FoundInFiles } from '../../shared/types';
import { GitError } from './errors';
import type { Repository } from './repository';

/** Finds text in the files of any version, without switching to it. */

const MAX_LINES = 1000;
/** Lines of generated files can be megabytes long. */
const MAX_TEXT = 300;
/** What stays in front of the match when a line is cut. */
const LEAD = 60;
const MAX_OUTPUT = 32 * 1024 * 1024;
const TIMEOUT = 120_000;

export interface FileSearch {
  /** A branch, tag or commit. */
  version: string;
  query: string;
  matchCase: boolean;
  /** Reads the query as a regular expression. */
  pattern: boolean;
}

/** Reads `git grep -z -n`: the path, a zero byte, the line number, another one, and the line. */
export function parseMatches(output: string, prefix: string): { path: string; line: number; text: string }[] {
  const found: { path: string; line: number; text: string }[] = [];
  let at = 0;
  while (at < output.length) {
    const name = output.indexOf('\0', at);
    const number = name < 0 ? -1 : output.indexOf('\0', name + 1);
    if (number < 0) break;
    const end = output.indexOf('\n', number + 1);
    const text = output.slice(number + 1, end < 0 ? undefined : end).replace(/\r$/, '');
    const path = output.slice(at, name);
    found.push({ path: path.startsWith(prefix) ? path.slice(prefix.length) : path, line: Number(output.slice(name + 1, number)), text });
    at = end < 0 ? output.length : end + 1;
  }
  return found;
}

/** Where the match is, and as much of the line as there’s room for. */
export function excerpt(text: string, { query, matchCase, pattern }: Pick<FileSearch, 'query' | 'matchCase' | 'pattern'>): { text: string; start: number; end: number } | { text: string } {
  const [line, wanted] = matchCase ? [text, query] : [text.toLowerCase(), query.toLowerCase()];
  // Some letters get longer in lower case, and then the places don’t fit anymore.
  const start = pattern || line.length !== text.length || wanted.length !== query.length ? -1 : line.indexOf(wanted);
  if (start < 0) return { text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text };
  const from = text.length > MAX_TEXT && start > LEAD ? start - LEAD : 0;
  const to = Math.min(text.length, Math.max(from + MAX_TEXT, start + query.length));
  const lead = from > 0 ? '…' : '';
  return {
    text: `${lead}${text.slice(from, to)}${to < text.length ? '…' : ''}`,
    start: start - from + lead.length,
    end: start - from + lead.length + query.length,
  };
}

export async function searchFiles(repo: Repository, search: FileSearch, signal?: AbortSignal): Promise<FoundInFiles> {
  const version = await repo.find(search.version);
  if (!version) throw new Error('This version doesn’t exist anymore. Choose another one.');
  // The settings of the user could change what gets printed.
  const args = ['-c', 'grep.column=false', 'grep', '--no-color', '-z', '-n', '-I', '--full-name', '--no-textconv', '--no-recurse-submodules'];
  const how = [search.pattern ? '--extended-regexp' : '--fixed-strings', ...(search.matchCase ? [] : ['--ignore-case'])];
  let output: string;
  try {
    // From the top, wherever Git gets started.
    ({ stdout: output } = await repo.read([...args, ...how, '-e', search.query, version.oid, '--'], { okCodes: [0, 1], signal, timeoutMs: TIMEOUT, maxBuffer: MAX_OUTPUT }));
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    if (error.kind === 'too-large') throw new Error('Too many lines have this. Search for something longer.', { cause: error });
    if (search.pattern && error.kind === 'unknown') throw new Error('Git can’t read this pattern. Check that every bracket is closed.', { cause: error });
    throw error;
  }
  const lines = parseMatches(output, `${version.oid}:`);
  const files = new Map<string, FileMatches>();
  for (const { path, line, text } of lines.slice(0, MAX_LINES)) {
    const file = files.get(path) ?? { path, matches: [] };
    files.set(path, file);
    file.matches.push({ line, ...excerpt(text, search) });
  }
  return { version, files: [...files.values()], lines: lines.length, more: lines.length > MAX_LINES };
}
