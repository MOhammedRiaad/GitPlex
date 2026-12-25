import { useEffect, useId } from 'react';
import type { OlderCommits } from '../../../src/shared/types';
import { timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';

/** Chooses the commit that staged changes go into, starting with the one that touched the same lines. */
export function CommitChoice({ commit, onChange }: { commit: string; onChange: (commit: string) => void }) {
  const client = useClient();
  const id = useId();
  const { value, error } = useLoaded<OlderCommits>(() => client.request('getOlderCommits', {}));
  const suggested = value?.suggested ?? null;
  useEffect(() => {
    if (suggested && commit === '') onChange(suggested);
    // Only when the answer arrives. Later, an empty choice is one the user made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggested]);

  if (error) return <p className="hint">{error}</p>;
  const commits = value?.commits ?? [];
  const isListed = commit === '' || commits.some(({ oid }) => oid === commit);
  return (
    <>
      <div className="field">
        <label htmlFor={id}>Which commit</label>
        <select id={id} value={commit} onChange={(event) => onChange(event.target.value)} data-initial-focus>
          {commit === '' && <option value="">{value ? 'Choose a commit' : 'Loading…'}</option>}
          {!isListed && <option value={commit}>Commit {commit.slice(0, 7)}</option>}
          {commits.map(({ oid, subject, date }) => (
            <option key={oid} value={oid}>
              {`${subject || '(no message)'}, ${timeAgo(date)}`}
            </option>
          ))}
        </select>
      </div>
      {suggested && commit === suggested && (
        <p className="hint">This commit last changed the lines you staged, so they most likely belong here.</p>
      )}
    </>
  );
}
