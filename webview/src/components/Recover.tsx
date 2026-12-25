import { useEffect, useState } from 'react';
import type { FileChange, Recovery, RecoveryEntry, RepoState } from '../../../src/shared/types';
import { splitPath, timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { FileBadge, Icon } from './Icon';

/** Loads `request` again whenever `key` changes. */
function useLoaded<T>(request: () => Promise<T>, key: unknown): { value: T | null; error: string | null } {
  const [loaded, setLoaded] = useState<{ value: T | null; error: string | null }>({ value: null, error: null });
  useEffect(() => {
    let current = true;
    request().then(
      (value) => current && setLoaded({ value, error: null }),
      (reason: Error) => current && setLoaded({ value: null, error: reason.message }),
    );
    return () => {
      current = false;
    };
    // The caller says through `key` when the answer could be different.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return loaded;
}

/** Earlier versions of files, and commits that no branch holds anymore. Read only while it’s open. */
export function Recover({ repo }: { repo: RepoState }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Recover">
      <details onToggle={(event) => event.target === event.currentTarget && setOpen(event.currentTarget.open)}>
        <summary>
          <h2 className="summary-title">
            <Icon name="code:history" />
            Recover lost work
          </h2>
        </summary>
        {open && <RecoverList repo={repo} />}
      </details>
    </section>
  );
}

function RecoverList({ repo }: { repo: RepoState }) {
  const client = useClient();
  const { start, busy } = useOperations();
  const { value, error } = useLoaded<Recovery>(() => client.request('getRecovery', {}), repo);
  if (error) return <p className="hint">{error}</p>;
  if (!value) return <p className="hint">Loading…</p>;
  const { entries, lost } = value;
  return (
    <div className="recover">
      {entries.length === 0 && lost.length === 0 && (
        <p className="hint">Nothing here yet. Git UI saves your files before every action, and they show up here.</p>
      )}
      {entries.length > 0 && (
        <>
          <p className="hint">Choose an action to see your files as they were before it.</p>
          <ul className="recover-list" aria-label="Recorded actions">
            {entries.map((entry) => (
              <Entry key={entry.id} entry={entry} head={repo.head.oid} />
            ))}
          </ul>
        </>
      )}
      {lost.length > 0 && (
        <>
          <h3>Commits without a branch</h3>
          <p className="hint">Git deletes these after a while. Create a branch to keep one.</p>
          <ul className="file-list" aria-label="Commits without a branch">
            {lost.map((commit) => (
              <li key={commit.oid} className="row">
                <button
                  type="button"
                  className="row-main"
                  title={`Create a branch at ${commit.subject}`}
                  disabled={busy}
                  onClick={() => void start({ type: 'createBranch', name: '', startPoint: commit.oid, checkout: false })}
                >
                  <Icon name="commit" />
                  <span className="row-name">{commit.subject || '(no message)'}</span>
                  <span className="row-detail">
                    {commit.oid.slice(0, 7)}, {timeAgo(commit.date)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Entry({ entry, head }: { entry: RecoveryEntry; head: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          <span className="row-name">{entry.label}</span>
          <span className="row-detail">
            {timeAgo(Math.round(entry.time / 1000))}
            {entry.undone && ', undone'}
          </span>
        </summary>
        {open && <EntryFiles entry={entry} head={head} />}
      </details>
    </li>
  );
}

function EntryFiles({ entry, head }: { entry: RecoveryEntry; head: string | null }) {
  const client = useClient();
  const { start, busy } = useOperations();
  const { value: files, error } = useLoaded<FileChange[]>(
    () => client.request('getRecoveryFiles', { entry: entry.id }),
    entry.id,
  );
  if (error) return <p className="hint">{error}</p>;
  if (!files) return <p className="hint">Loading…</p>;
  const restore = (paths: string[]) => void start({ type: 'restoreFiles', entry: entry.id, paths });
  const { commit } = entry;
  return (
    <div className="recover-entry">
      {files.length === 0 ? (
        <p className="hint">This action didn’t replace or delete any files.</p>
      ) : (
        <ul aria-label={`Files before ${entry.label}`}>
          {files.map((file) => {
            const { name, folder } = splitPath(file.path);
            return (
              <li key={file.path} className="recover-file" title={file.path}>
                <FileBadge kind={file.kind} />
                <span className="row-name">{name}</span>
                <span className="row-detail">{folder}</span>
                <button
                  type="button"
                  className="link"
                  aria-label={`Bring back ${name}`}
                  disabled={busy}
                  onClick={() => restore([file.path])}
                >
                  Bring back
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {files.length > 1 && (
        <button type="button" className="secondary" disabled={busy} onClick={() => restore(files.map((file) => file.path))}>
          Bring back all {files.length} files
        </button>
      )}
      {commit && commit !== head && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void start({ type: 'createBranch', name: '', startPoint: commit, checkout: false })}
        >
          <Icon name="branch" />
          New branch from before this
        </button>
      )}
    </div>
  );
}
