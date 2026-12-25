import { useState } from 'react';
import type { RepoState } from '../../../src/shared/types';
import { stashName, timeAgo } from '../lib/format';
import { useOperations } from '../lib/operations';
import { Count } from './Count';
import { Icon, IconButton } from './Icon';
import { StashFiles } from './StashFiles';

export function Stashes({ repo, beginner }: { repo: RepoState; beginner: boolean }) {
  const { start, busy } = useOperations();
  const [open, setOpen] = useState<string | null>(null);
  const { stashes } = repo;
  // A file can be in both lists. A slash at the end marks a repository inside this one, which stays out.
  const changed = new Map([...repo.unstaged, ...repo.staged].map((file) => [file.path, file]));
  const files = [...changed.values()].filter(({ path }) => !path.endsWith('/')).sort((a, b) => a.path.localeCompare(b.path));
  const hasChanges = changed.size > 0;
  if (stashes.length === 0 && !hasChanges) return null;
  return (
    <section aria-label="Stashes">
      <div className="title-row">
        <h2>
          Stashes
          {stashes.length > 0 && <Count value={stashes.length} />}
        </h2>
        <button
          type="button"
          className="link"
          disabled={busy || !hasChanges || !repo.head.oid}
          onClick={() => void start({ type: 'stash', message: '', untracked: true }, { files })}
        >
          <Icon name="stash" />
          Stash changes
        </button>
      </div>
      {beginner && stashes.length === 0 && (
        <p className="hint">Not ready to commit? Put your changes aside and bring them back later.</p>
      )}
      {stashes.length > 0 && (
        <ul className="file-list" aria-label="Stashed changes">
          {stashes.map((stash) => {
            const name = stashName(stash);
            return (
              <li key={stash.oid}>
                <div className="row">
                  <button
                    type="button"
                    className="row-main"
                    title={`Bring back ${name}`}
                    disabled={busy}
                    onClick={() => void start({ type: 'applyStash', stash: stash.oid, keep: false })}
                  >
                    <Icon name="stash" />
                    <span className="row-name">{name}</span>
                    <span className="row-detail">{timeAgo(stash.date)}</span>
                  </button>
                  <span className="row-actions">
                    <IconButton
                      icon={open === stash.oid ? 'code:chevron-up' : 'code:list-unordered'}
                      label={`Show what’s in ${name}`}
                      expanded={open === stash.oid}
                      onClick={() => setOpen(open === stash.oid ? null : stash.oid)}
                    />
                    <IconButton
                      icon="branch"
                      label={`Bring back ${name} on a new branch`}
                      disabled={busy}
                      onClick={() => void start({ type: 'branchFromStash', stash: stash.oid, name: '' })}
                    />
                    <IconButton
                      icon="code:trash"
                      label={`Delete stash ${name}`}
                      disabled={busy}
                      onClick={() => void start({ type: 'dropStash', stash: stash.oid })}
                    />
                  </span>
                </div>
                {open === stash.oid && <StashFiles key={stash.oid} stash={stash.oid} name={name} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
