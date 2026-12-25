import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import type { ConflictFile, FileChange, PlaceChoice } from '../../shared/types';
import { toText } from './patch';
import type { Repository } from './repository';
import { resolveContained } from './safePath';

/**
 * Reads the marks that Git leaves in a file with conflicts, and writes the file without them.
 *
 * Files can have any encoding, so everything here is text with one character per byte (latin1).
 * Lines keep their line breaks. Only `toConflictFile` turns them into text for people.
 */

export interface Place {
  /** The number of its first mark, counting from 1. */
  line: number;
  ours: string[];
  /** Before both changes. Only there when Git is set to show it. */
  base: string[] | null;
  theirs: string[];
}

export interface Conflict {
  /** Changes whenever the content of the file does. */
  id: string;
  /** Lines that stay, and the places to decide about. */
  parts: (string[] | Place)[];
  /** Which versions end without a line break. Git’s marks don’t show that. */
  endless: { ours: boolean; theirs: boolean };
}

export type ConflictResult =
  | { ok: true; conflict: Conflict }
  | { ok: false; status: 'none' | 'unmarked' }
  | { ok: false; status: 'unsupported'; reason: string };

const MAX_BYTES = 5 * 1024 * 1024;
/** More would be slow to show, and one side for the whole file is the better choice then. */
const MAX_LINES = 5000;
const CONTEXT = 3;
/** How many characters a mark has, unless .gitattributes says something else. */
const MARK_SIZE = 7;

const isPlace = (part: string[] | Place): part is Place => !Array.isArray(part);
const unsupported = (reason: string): ConflictResult => ({ ok: false, status: 'unsupported', reason });

/** Splits a file at its conflict marks. Null when some of them are missing or could be part of the text. */
export function parseConflicts(text: string, size = MARK_SIZE): (string[] | Place)[] | null {
  const kinds = new Map(['<', '|', '=', '>'].map((mark) => [mark.repeat(size), mark]));
  const markOf = (line: string) => {
    const kind = kinds.get(line.slice(0, size));
    if (kind === undefined) return null;
    const rest = line.slice(size);
    // `=======` never carries a label; longer runs belong to an inner conflict.
    if (kind === '=') return /^\r?\n?$/.test(rest) ? kind : null;
    return /^(?: .*)?\r?\n?$/.test(rest) ? kind : null;
  };
  const parts: (string[] | Place)[] = [[]];
  let place: Place | null = null;
  let current = parts[0] as string[];
  for (const [index, line] of splitLines(text).entries()) {
    const mark = markOf(line);
    if (place === null) {
      if (mark === '>') return null;
      if (mark !== '<') {
        current.push(line);
        continue;
      }
      place = { line: index + 1, ours: [], base: null, theirs: [] };
      current = place.ours;
    } else if (mark === null) {
      current.push(line);
    } else if (mark === '|' && current === place.ours) {
      current = place.base = [];
    } else if (mark === '=' && current !== place.theirs) {
      current = place.theirs;
    } else if (mark === '>' && current === place.theirs) {
      parts.push(place, (current = []));
      place = null;
    } else {
      return null;
    }
  }
  return place === null ? parts.filter((part) => isPlace(part) || part.length > 0) : null;
}

function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** The file with these choices, one for each place in order. Places without a choice keep their marks. */
export function settle(text: string, { parts, endless }: Conflict, choices: readonly (PlaceChoice | null)[]): string {
  const lines = splitLines(text);
  let place = 0;
  let at = 0;
  const written = parts.map((part, index) => {
    if (!isPlace(part)) {
      at += part.length;
      return part.join('');
    }
    const choice = choices[place++] ?? null;
    const start = part.line - 1;
    const end = start + part.ours.length + (part.base ? part.base.length + 1 : 0) + part.theirs.length + 3;
    at = end;
    if (choice === null) return lines.slice(start, end).join('');
    const sides = choice.split('-') as ('ours' | 'theirs')[];
    const result = sides.map((side) => part[side].join('')).join('');
    const last = sides.at(-1)!;
    const ends = index === parts.length - 1 && part[last].length > 0 && endless[last];
    return ends ? result.replace(/\r?\n$/, '') : result;
  });
  return written.join('') + lines.slice(at).join('');
}

export function countPlaces({ parts }: Conflict): number {
  return parts.filter(isPlace).length;
}

/** What’s left to decide in one file, with its text. */
export async function readConflict(
  repo: Repository,
  file: FileChange | undefined,
): Promise<{ result: ConflictResult; text: string }> {
  const answer = (result: ConflictResult, text = '') => ({ result, text });
  if (!file) return answer({ ok: false, status: 'none' });
  if (file.submodule) return answer(unsupported('This is another repository inside yours. Choose one side for all of it.'));
  if (file.conflict !== 'both-changed' && file.conflict !== 'both-added') {
    return answer(unsupported('Only one side has this file, so there’s nothing to choose inside it.'));
  }
  const check = await resolveContained(repo.root, file.path, { noFollowLeaf: true });
  if (!check.inside) return answer(unsupported('This isn’t a normal file. Choose one side for all of it.'));
  const path = check.path;
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile()) return answer(unsupported('This isn’t a normal file. Choose one side for all of it.'));
  if (info.size > MAX_BYTES) return answer(unsupported('This file is too large to show here. Open it in the editor instead.'));
  const text = (await readFile(path)).toString('latin1');
  if (text.includes('\0')) return answer(unsupported('This file isn’t text. Choose one side for all of it.'));
  const parts = parseConflicts(text, await markSize(repo, file.path));
  if (parts === null) {
    return answer(
      unsupported('Some conflict marks in this file are incomplete, or its text looks like them. Open it in the editor instead.'),
    );
  }
  if (!parts.some(isPlace)) return answer({ ok: false, status: 'unmarked' });
  const lines = parts.filter(isPlace).reduce((sum, { ours, base, theirs }) => sum + ours.length + (base?.length ?? 0) + theirs.length, 0);
  if (lines > MAX_LINES) {
    return answer(unsupported('There’s too much to show here. Choose one side for the file, or open it in the editor.'));
  }
  const last = parts.at(-1)!;
  const [ours, theirs] = isPlace(last)
    ? await Promise.all([endsWithoutBreak(repo, ':2', file.path), endsWithoutBreak(repo, ':3', file.path)])
    : [false, false];
  const id = createHash('sha256').update(text, 'latin1').digest('hex').slice(0, 16);
  return answer({ ok: true, conflict: { id, parts, endless: { ours, theirs } } }, text);
}

async function markSize(repo: Repository, path: string): Promise<number> {
  const { stdout } = await repo.read(['check-attr', '-z', 'conflict-marker-size', '--', path]);
  const size = Number(stdout.split('\0')[2]);
  return Number.isInteger(size) && size > 0 && size < 1000 ? size : MARK_SIZE;
}

/** `stage` is how Git calls one side of a conflict: “:2” for ours and “:3” for theirs. */
async function endsWithoutBreak(repo: Repository, stage: string, path: string): Promise<boolean> {
  // Read raw blob bytes without invoking smudge filters, capped at MAX_BYTES.
  const content = await repo.blob(stage, path, { filters: false, maxBuffer: MAX_BYTES }).catch(() => null);
  return content !== null && content.length > 0 && content.at(-1) !== 0x0a;
}

export function toConflictFile(result: ConflictResult): ConflictFile {
  if (!result.ok) return result.status === 'unsupported' ? { status: 'unsupported', reason: result.reason } : { status: result.status };
  const { id, parts } = result.conflict;
  const show = (lines: string[]) => lines.map((line) => toText(line.replace(/\r?\n$/, '')));
  const around = (index: number) => {
    const part = parts[index];
    return part && !isPlace(part) ? part : [];
  };
  return {
    status: 'places',
    id,
    places: parts.flatMap((part, index) => {
      if (!isPlace(part)) return [];
      const [above, below] = [around(index - 1), around(index + 1)];
      // The place above already shows the first lines of the text between them.
      const from = index > 1 ? Math.max(CONTEXT, above.length - CONTEXT) : Math.max(0, above.length - CONTEXT);
      return {
        line: part.line,
        before: show(above.slice(from)),
        ours: show(part.ours),
        base: part.base && show(part.base),
        theirs: show(part.theirs),
        after: show(below.slice(0, CONTEXT)),
      };
    }),
  };
}
