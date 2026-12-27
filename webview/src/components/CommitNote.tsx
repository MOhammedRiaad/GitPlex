import { useId, useState } from 'react';
import type { CommitDetails, RepoState } from '../../../src/shared/types';
import { useOperations } from '../lib/operations';
import { Icon } from './Icon';

/** What a note is, in the one sentence that matters. */
const KEEPS_COMMIT = 'A note adds text without changing the commit, so it also works for pushed commits.';

/** The note of the selected commit, to read, write and share. */
export function CommitNote({ commit, repo, expert }: { commit: CommitDetails; repo: RepoState; expert: boolean }) {
  const { start, busy } = useOperations();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const { note, noteProblem, oid } = commit;
  if (noteProblem) return <p className="hint">{noteProblem}</p>;

  const save = async (text: string) => {
    const result = await start({ type: 'setNote', commit: oid, text });
    if (result?.status === 'done') setDraft(null);
  };
  return (
    <section className="commit-note" aria-label="Note">
      {draft !== null ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save(draft);
          }}
        >
          <div className="field">
            <label htmlFor={id}>Note</label>
            <textarea id={id} rows={4} value={draft} autoFocus aria-describedby={`${id}-about`} onChange={(event) => setDraft(event.target.value)} />
          </div>
          <p id={`${id}-about`} className="hint">
            {KEEPS_COMMIT}
          </p>
          <div className="button-row">
            <button type="submit" className="primary" disabled={busy || draft.trim() === ''}>
              Save note
            </button>
            <button type="button" className="secondary" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          {note !== undefined && (
            <>
              <h3>Note</h3>
              <p className="commit-body">{note.trimEnd()}</p>
              <p className="hint">
                {KEEPS_COMMIT} If the commit is rewritten, by amending or rebasing for example, the new version usually starts without
                it.
              </p>
            </>
          )}
          <div className="button-row">
            <button type="button" className="link" disabled={busy} onClick={() => setDraft(note?.trimEnd() ?? '')}>
              <Icon name="code:note" />
              {note === undefined ? 'Add a note' : 'Change the note'}
            </button>
            {note !== undefined && (
              <button type="button" className="link" disabled={busy} onClick={() => void start({ type: 'setNote', commit: oid, text: '' })}>
                <Icon name="code:trash" />
                Remove the note
              </button>
            )}
          </div>
        </>
      )}
      {expert && repo.remotes.length > 0 && (
        <div className="button-row">
          {repo.remotes.map((remote) => (
            <span key={remote} className="button-row">
              {repo.notes && (
                <button type="button" className="link" disabled={busy} onClick={() => void start({ type: 'pushNotes', remote })}>
                  Send notes to {remote}
                </button>
              )}
              <button type="button" className="link" disabled={busy} onClick={() => void start({ type: 'getNotes', remote })}>
                Get notes from {remote}
              </button>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
