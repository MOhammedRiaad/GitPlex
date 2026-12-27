import { useEffect, useId } from 'react';
import type { OlderCommits } from '../../../src/shared/types';
import { timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';

const KINDS = {
  /** The commit that staged changes go into, starting with the one that touched the same lines. */
  add: {
    label: 'Which commit',
    suggest: (older: OlderCommits) => older.suggested,
    hint: 'This commit last changed the lines you staged, so they most likely belong here.',
  },
  /** The first commit to move, starting with the oldest that nobody else has. */
  move: {
    label: 'First commit to move',
    suggest: (older: OlderCommits) => older.oldestLocal,
    hint: null,
  },
};

export function CommitChoice({
  kind,
  commit,
  onChange,
}: {
  kind: keyof typeof KINDS;
  commit: string;
  onChange: (commit: string, silent?: boolean) => void;
}) {
  const { label, suggest, hint } = KINDS[kind];
  const client = useClient();
  const id = useId();
  const { value, error } = useLoaded<OlderCommits>(() => client.request('getOlderCommits', {}));
  const suggested = value ? suggest(value) : null;
  useEffect(() => {
    if (suggested && commit === '') onChange(suggested, true);
    // Only when the answer arrives. Later, an empty choice is one the user made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggested]);

  if (error) return <p role="alert" className="hint">{error}</p>;
  const commits = value?.commits ?? [];
  const isListed = commit === '' || commits.some(({ oid }) => oid === commit);
  return (
    <>
      <div className="field">
        <label htmlFor={id}>{label}</label>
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
      {kind === 'move' && <p className="hint">Every newer commit moves too.</p>}
      {hint && suggested && commit === suggested && <p className="hint">{hint}</p>}
    </>
  );
}
