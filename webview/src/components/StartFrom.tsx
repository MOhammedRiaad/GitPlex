import { useId } from 'react';
import type { CommitDetails, RepoState } from '../../../src/shared/types';
import { currentVersion, timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { VersionSelect } from './VersionSelect';

/** The commit a new branch would start at, or null when what was chosen isn’t there anymore. */
export function startCommit({ head, refs }: RepoState, startPoint: string | undefined): string | null {
  if (!startPoint) return head.oid;
  return refs.find((ref) => ref.fullName === startPoint)?.oid ?? (/^[0-9a-f]{40,}$/.test(startPoint) ? startPoint : null);
}

interface Props {
  /** Undefined for what’s checked out. */
  value: string | undefined;
  /** What the form was opened with, which stays in the list. */
  opened: string | undefined;
  repo: RepoState;
  onChange: (startPoint: string | undefined) => void;
}

/** Where a new branch starts. */
export function StartFrom({ value, opened, repo, onChange }: Props) {
  const hint = useId();
  const current = currentVersion(repo.head);
  const chosen = value ?? current;
  if (!chosen) return null;
  const oid = startCommit(repo, value);
  return (
    <>
      <VersionSelect
        label="Start from"
        value={chosen}
        also={[opened, current]}
        describedBy={hint}
        refs={repo.refs}
        onChange={(version) => onChange(version === current ? undefined : version)}
      />
      <div id={hint} className="start-hint">{oid && <StartHint oid={oid} remote={repo.refs.some((ref) => ref.fullName === chosen && ref.kind === 'remote')} />}</div>
    </>
  );
}

function StartHint({ oid, remote }: { oid: string; remote: boolean }) {
  const client = useClient();
  const { value } = useLoaded<{ oid: string; commit: CommitDetails }>(async () => ({ oid, commit: await client.request('getCommit', { oid }) }), oid);
  // The last answer stays until the next one is here, and would describe another start.
  const commit = value?.oid === oid ? value.commit : null;
  return (
    <>
      <p className="hint">
        {/* The space keeps the line, so that what’s below doesn’t jump. */}
        {commit ? `${oid.slice(0, 7)} “${commit.subject || '(no message)'}”, ${timeAgo(commit.date)}` : '\u00a0'}
      </p>
      {remote && <p className="hint">This is how your computer last saw it. Fetch first to start from the newest commits.</p>}
    </>
  );
}
