import { useState } from 'react';
import type { Ref, RepoState } from '../../../src/shared/types';
import { useOperations } from '../lib/operations';
import { Count } from './Count';
import { Icon, IconButton } from './Icon';

const FILTER_FROM = 8;

export function Branches({ repo }: { repo: RepoState }) {
  const { start, busy } = useOperations();
  const [filter, setFilter] = useState('');
  const matches = (ref: Ref) => ref.name.toLowerCase().includes(filter.trim().toLowerCase());
  const all = repo.refs.filter((ref) => ref.kind !== 'tag');
  const isCurrent = (ref: Ref) => ref.name === repo.head.branch;
  const local = all
    .filter((ref) => ref.kind === 'local' && matches(ref))
    .sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)));
  const localNames = new Set(all.filter((ref) => ref.kind === 'local').map((ref) => ref.name));
  // Remote branches you already work on are listed under your own.
  const remote = all.filter((ref) => ref.kind === 'remote' && matches(ref) && !localNames.has(withoutRemote(repo, ref)));

  return (
    <section aria-label="Branches">
      <div className="title-row">
        <h2>Branches</h2>
        <button
          type="button"
          className="link"
          disabled={busy || !repo.head.oid}
          onClick={() => void start({ type: 'createBranch', name: '', checkout: true })}
        >
          <Icon name="branch" />
          New branch
        </button>
      </div>
      {all.length > FILTER_FROM && (
        <input
          type="search"
          aria-label="Filter branches"
          placeholder="Filter branches"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}
      <ul className="file-list" aria-label="Your branches">
        {local.map((ref) => (
          <LocalBranch key={ref.fullName} branch={ref} current={isCurrent(ref)} />
        ))}
      </ul>
      {filter && local.length + remote.length === 0 && <p className="hint">No branch matches “{filter}”.</p>}
      {remote.length > 0 && (
        <details open={filter !== ''}>
          <summary>
            On the remote
            <Count value={remote.length} />
          </summary>
          <ul className="file-list" aria-label="Remote branches">
            {remote.map((ref) => (
              <li key={ref.fullName} className="row">
                <button
                  type="button"
                  className="row-main"
                  title={`Work on ${ref.name}`}
                  disabled={busy}
                  onClick={() => void start({ type: 'trackBranch', remoteBranch: ref.name })}
                >
                  <Icon name="remote" />
                  <span className="row-name">{ref.name}</span>
                </button>
                <span className="row-actions">
                  <IconButton
                    icon="merge"
                    label={`Merge ${ref.name} into the current branch`}
                    disabled={busy}
                    onClick={() => void start({ type: 'merge', source: ref.name, strategy: 'auto' })}
                  />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function LocalBranch({ branch, current }: { branch: Ref; current: boolean }) {
  const { start, busy } = useOperations();
  const { name, ahead = 0, behind = 0 } = branch;
  const distance = [ahead > 0 && `${ahead} to push`, behind > 0 && `${behind} to pull`].filter(Boolean).join(', ');
  return (
    <li className="row" aria-current={current ? 'true' : undefined}>
      <button
        type="button"
        className="row-main"
        title={current ? `${name} is the current branch` : `Switch to ${name}`}
        disabled={busy}
        aria-disabled={current}
        onClick={() => {
          if (!current) void start({ type: 'switchBranch', branch: name });
        }}
      >
        <Icon name={current ? 'code:check' : 'branch'} />
        <span className="row-name">{name}</span>
        {distance && <span className="row-detail">{distance}</span>}
      </button>
      <span className="row-actions">
        {!current && (
          <IconButton
            icon="merge"
            label={`Merge ${name} into the current branch`}
            disabled={busy}
            onClick={() => void start({ type: 'merge', source: name, strategy: 'auto' })}
          />
        )}
        <IconButton
          icon="code:edit"
          label={`Rename ${name}`}
          disabled={busy}
          onClick={() => void start({ type: 'renameBranch', from: name, to: name })}
        />
        {!current && (
          <IconButton
            icon="code:trash"
            label={`Delete ${name}`}
            disabled={busy}
            onClick={() => void start({ type: 'deleteBranch', branch: name, force: false })}
          />
        )}
      </span>
    </li>
  );
}

function withoutRemote(repo: RepoState, ref: Ref): string {
  const remote = repo.remotes.find((name) => ref.name.startsWith(`${name}/`));
  return remote ? ref.name.slice(remote.length + 1) : ref.name;
}
