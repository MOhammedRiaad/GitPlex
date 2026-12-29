import type { Repository } from './repository';
import { assertSafeRef } from './safePath';

/** Text attached to a commit, which leaves the commit itself as it is. */

export const DEFAULT_NOTES_REF = 'refs/notes/commits';
/** Where notes from a remote wait until they’re combined with the ones here. Not below refs/notes, so restore points leave it alone. */
export const INCOMING_NOTES_REF = 'refs/worktree/gitplex-notes/incoming';

/** Git refuses to keep notes anywhere else, and so does this. */
export function isNotesRef(ref: string): boolean {
  // eslint-disable-next-line no-control-regex
  return ref.startsWith('refs/notes/') && !/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|\/$/.test(ref);
}

/** The ref Git keeps notes in here, which can be set to something that isn’t one. */
export async function notesRef(repo: Repository): Promise<string> {
  return (await repo.setting('core.notesRef')) || DEFAULT_NOTES_REF;
}

export interface Note {
  /** The text, or undefined without a note. */
  note?: string;
  /** Why Git can’t show notes here. */
  noteProblem?: string;
}

export async function readNote(repo: Repository, commit: string): Promise<Note> {
  assertSafeRef(commit, 'commit');
  const { stdout, code } = await repo.read(['notes', 'show', commit], { okCodes: [0, 1, 128] });
  if (code === 0) return { note: stdout };
  if (code === 1) return {};
  return { noteProblem: 'Git can’t read the notes here. The setting core.notesRef may point outside refs/notes/.' };
}

/** The commits that have a note. */
export async function notedCommits(repo: Repository): Promise<string[]> {
  const { stdout, code } = await repo.read(['notes', 'list'], { okCodes: [0, 128] });
  if (code !== 0) return [];
  return stdout.split('\n').flatMap((line) => line.split(' ')[1] ?? []);
}

/** How Git stores a note: without trailing spaces, and without more than one empty line in a row. */
export function tidyNote(text: string): string {
  const lines = text.replaceAll('\r\n', '\n').split('\n').map((line) => line.trimEnd());
  const tidy = lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  return tidy ? `${tidy}\n` : '';
}
