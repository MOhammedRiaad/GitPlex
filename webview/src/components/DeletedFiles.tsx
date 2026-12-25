import { useState } from 'react';
import type { DeletedFile, RepoState } from '../../../src/shared/types';
import { splitPath, timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { FileBadge, Icon } from './Icon';
import { useLongList } from './LongList';

/** Files that earlier commits deleted. Git compares many commits to find them, so only while it’s open. */
export function DeletedFiles({ repo }: { repo: RepoState }) {
  const [open, setOpen] = useState(false);
  if (!repo.head.oid) return null;
  return (
    <details onToggle={(event) => event.target === event.currentTarget && setOpen(event.currentTarget.open)}>
      <summary>Files deleted in earlier commits</summary>
      {open && <Deleted repo={repo} />}
    </details>
  );
}

function Deleted({ repo }: { repo: RepoState }) {
  const client = useClient();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  // Bringing a file back stages it, and then it isn’t gone anymore.
  const staged = repo.staged.map((file) => file.path).join('\n');
  const { value, error } = useLoaded(
    async () => ({ ...(await client.request('getDeletedFiles', { query })), query }),
    query,
    repo.root,
    repo.head.oid,
    staged,
  );
  const searching = value !== null && value.query !== query;
  return (
    <div className="recover-entry">
      <form
        className="search-row"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(text.trim());
        }}
      >
        <input
          type="search"
          aria-label="Name of a deleted file or folder"
          placeholder="Name of a file or folder"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="secondary">
          <Icon name="code:search" />
          Find
        </button>
      </form>
      <div role="status" className="hint">
        {error ?? (value === null ? 'Loading…' : searching ? 'Searching…' : describe(value.files.length, value.more, query))}
      </div>
      {value && !error && value.files.length > 0 && <List files={value.files} />}
    </div>
  );
}

function describe(count: number, more: boolean, query: string): string {
  if (count > 0) return more ? 'These are the most recent ones. Search for a name to find older ones.' : '';
  // Without a name, Git only looked at the newest commits that delete something.
  if (query) return `No deleted file has “${query}” in its name.`;
  return more ? 'The files deleted most recently are all back. Search for a name to find older ones.' : 'No commit on this branch deleted a file that’s still gone.';
}

function List({ files }: { files: DeletedFile[] }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const [shown, more] = useLongList(files);
  return (
    <ul className="deleted-files" aria-label="Deleted files">
      {shown.map(({ path, commit, before }) => {
        const { name, folder } = splitPath(path);
        const about = `Deleted in “${commit.subject || '(no message)'}” by ${commit.author}, ${timeAgo(commit.date)}`;
        return (
          <li key={path} className="recover-file">
            <button
              type="button"
              className="row-main"
              title={`${path}\n${about}`}
              onClick={() => void client.request('openDiff', { path, commit: commit.oid }).catch(report)}
            >
              <FileBadge kind="deleted" />
              <span className="row-name">{name}</span>
              <span className="row-detail">
                {folder && `${folder}, `}
                {timeAgo(commit.date)}
              </span>
            </button>
            <button
              type="button"
              className="link"
              aria-label={`Bring back ${path}`}
              disabled={busy}
              onClick={() => void start({ type: 'takeVersion', commit: before, paths: [path] })}
            >
              Bring back
            </button>
          </li>
        );
      })}
      {more}
    </ul>
  );
}
