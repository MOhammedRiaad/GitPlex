import type { OperationRequest, RepoState } from '../../shared/types';
import { INCOMING_NOTES_REF, isNotesRef, tidyNote } from '../git/notes';
import type { PlanContext } from './context';
import { accept, NO_REMOTE, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** Notes on commits, and sharing them. A normal push and fetch leave them alone. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

export interface NoteFacts {
  /** Where Git keeps notes here. */
  ref: string;
  /** The note of the commit in question, or null. */
  note: string | null;
  /** Whether there are any notes on this computer. */
  any: boolean;
}

function refuseRef(ref: string): Planned {
  return refuse(`Git is set to keep notes in “${ref}”, which isn’t below refs/notes/, so GitPlex won’t change them.`, 'Change the setting core.notesRef.');
}

export function planSetNote(request: Request<'setNote'>, { state, target, notes }: PlanContext): Planned {
  if (!notes) return refuse('That commit wasn’t found.');
  if (!isNotesRef(notes.ref)) return refuseRef(notes.ref);
  if (!target) return refuse('That commit wasn’t found.');
  const text = tidyNote(request.text);
  if (text === '' && notes.note === null) return refuse('This commit has no note.');
  if (notes.note !== null && tidyNote(notes.note) === text) return refuse('That’s the note it has already.');
  const subject = shorten(target.subject || '(no message)');
  const remove = text === '';
  const title = remove ? 'Remove the note' : notes.note === null ? 'Add a note' : 'Change the note';
  const keeps = 'The commit itself doesn’t change, so this also works for commits that are already pushed.';
  return accept({
    title,
    summary: remove
      ? `Removes the note from “${subject}”. ${keeps}`
      : `${notes.note === null ? 'Adds a note to' : 'Replaces the note on'} “${subject}”. ${keeps}`,
    steps: [
      remove
        ? step(['notes', 'remove', request.commit], 'Takes the note away.')
        : step(['notes', 'add', '-f', '-F', '-', request.commit], 'Saves the text as the note of this commit. Git reads it from GitPlex.'),
    ],
    ...(remove ? {} : { input: Buffer.from(text), seal: text }),
    risk: 'safe',
    // While files have conflicts, restore points can’t take anything back.
    undo: state.conflicted.length > 0 ? { available: false, note: 'This can’t be undone while files have conflicts.' } : UNDO_YES,
    confirmLabel: remove ? 'Remove note' : 'Save note',
    label: `${title.replace('the note', 'a note')} on “${subject}”`,
    doneMessage: remove ? 'Removed the note.' : 'Saved the note.',
    state,
  });
}

/** Why notes can’t go to or come from that remote, or null. */
function remoteProblem(remote: string, state: RepoState): Planned | null {
  if (state.remotes.length === 0) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  if (!state.remotes.includes(remote)) return refuse(`There’s no remote named “${remote}”.`);
  if (remote.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so GitPlex won’t use it.`);
  return null;
}

export function planPushNotes({ remote }: Request<'pushNotes'>, { state, notes }: PlanContext): Planned {
  const problem = remoteProblem(remote, state);
  if (problem) return problem;
  if (!notes || !isNotesRef(notes.ref)) return refuseRef(notes?.ref ?? '');
  if (!notes.any) return refuse('There are no notes on this computer yet.');
  return accept({
    title: 'Send notes',
    summary: `Uploads your notes to “${remote}”. A normal push leaves them out. Anyone who can read the remote can read them.`,
    steps: [step(['push', remote, `${notes.ref}:${notes.ref}`], 'Uploads the notes. Your branches and tags stay as they are.')],
    risk: 'safe',
    undo: { available: false, note: 'Undo can’t take back a push, because other people may already have it.' },
    confirmLabel: 'Send notes',
    doneMessage: `Your notes are on ${remote} now.`,
    restorePoint: false,
    state,
  });
}

export function planGetNotes({ remote }: Request<'getNotes'>, { state, notes }: PlanContext): Planned {
  const problem = remoteProblem(remote, state);
  if (problem) return problem;
  if (!notes || !isNotesRef(notes.ref)) return refuseRef(notes?.ref ?? '');
  return accept({
    title: 'Get notes',
    summary: `Gets the notes from “${remote}” and adds them to yours. Where both sides changed the note of one commit, it keeps both texts, one after the other. Your commits and files don’t change.`,
    steps: [
      step(['fetch', '--no-tags', '--no-recurse-submodules', remote, `+${notes.ref}:${INCOMING_NOTES_REF}`], 'Downloads them next to yours, without touching yours.'),
      step(['notes', 'merge', '-s', 'union', INCOMING_NOTES_REF], 'Combines both, without throwing anything away.'),
      step(['update-ref', '-d', INCOMING_NOTES_REF], 'Removes the downloaded copy.'),
    ],
    risk: 'safe',
    undo: UNDO_YES,
    confirmLabel: 'Get notes',
    label: `Get notes from ${remote}`,
    doneMessage: `Got the notes from ${remote}.`,
    state,
  });
}
