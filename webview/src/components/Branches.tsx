import { useState } from 'react';
import { forkChoice } from '../../../src/shared/fork';
import type { Ref, RepoState, WebsiteInfo, Worktree } from '../../../src/shared/types';
import { useClient } from '../lib/host';
import { currentVersion } from '../lib/format';
import { useOperations } from '../lib/operations';
import { BranchLinks } from './Website';
import { Count } from './Count';
import { Icon, IconButton } from './Icon';

const FILTER_FROM = 8;

export function Branches({ repo, expert, website }: { repo: RepoState; expert: boolean; website: WebsiteInfo | null }) {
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
  const upstreams = all.filter((ref) => ref.kind === 'remote');
  const fork = forkChoice(repo);
  const onRemote = new Set(repo.refs.filter((ref) => ref.kind === 'remote').map((ref) => withoutRemote(repo, ref)));

  return (
    <section aria-label="Branches">
      <div className="title-row">
        <h2>Branches</h2>
        {localNames.size > 1 && (
          <button
            type="button"
            className="link"
            disabled={busy}
            title="Delete branches that you don’t need anymore"
            onClick={() => void start({ type: 'deleteBranches', branches: [] })}
          >
            <Icon name="code:clear-all" />
            Clean up
          </button>
        )}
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
      {repo.remotes.length > 0 && repo.head.oid && (
        <button
          type="button"
          className="link"
          disabled={busy}
          title="Download someone’s pull request, and switch to it"
          onClick={() => void start({ type: 'getPullRequest', which: '' }, { remotes: repo.remotes })}
        >
          <Icon name="code:git-pull-request" />
          Get a pull request
        </button>
      )}
      {fork && repo.head.oid && (
        <button
          type="button"
          className="link"
          disabled={busy}
          title={`Get what’s new in the original project (${fork.from}), and send it to your fork`}
          onClick={() =>
            void start(
              { type: 'updateFork', ...fork, push: true },
              { remotes: repo.remotes, branches: repo.refs.filter((ref) => ref.kind === 'local').map((ref) => ref.name) },
            )
          }
        >
          <Icon name="code:repo-forked" />
          Update your fork
        </button>
      )}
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
          <LocalBranch
            key={ref.fullName}
            branch={ref}
            current={isCurrent(ref)}
            head={currentVersion(repo.head)}
            elsewhere={repo.worktrees.find((tree) => tree.branch === ref.name && !tree.current) ?? null}
            upstreams={expert ? upstreams.map((other) => other.name) : []}
            sameName={upstreams.find((other) => withoutRemote(repo, other) === ref.name)?.name ?? null}
            // The host refuses those that aren’t on a remote, so only offer the ones that look pushed.
            website={website?.available && (onRemote.has(ref.name) || (ref.upstream !== undefined && !ref.upstreamGone)) ? website : null}
          />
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
                  {website?.available && <BranchLinks branch={ref} server={website.name} />}
                  <CompareButton branch={ref} head={currentVersion(repo.head)} />
                  <IconButton
                    icon="merge"
                    label={`Merge ${ref.name} into the current branch`}
                    disabled={busy}
                    onClick={() => void start({ type: 'merge', source: ref.name, strategy: 'auto' })}
                  />
                  <IconButton
                    icon="code:trash"
                    label={`Delete ${ref.name} on the remote`}
                    disabled={busy}
                    onClick={() => void start({ type: 'deleteRemoteBranch', branch: ref.name })}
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

function CompareButton({ branch, head }: { branch: Ref; head: string | null }) {
  const client = useClient();
  if (!head) return null;
  return (
    <IconButton
      icon="code:git-compare"
      label={`Compare ${branch.name} with the current branch`}
      onClick={() => void client.request('openCompare', { left: head, right: branch.fullName })}
    />
  );
}

function LocalBranch({
  branch,
  current,
  head,
  elsewhere,
  upstreams,
  sameName,
  website,
}: {
  branch: Ref;
  current: boolean;
  head: string | null;
  /** Another folder that has this branch open. */
  elsewhere: Worktree | null;
  /** Remote branches to link it to. */
  upstreams: readonly string[];
  /** The remote branch with the same name, which is most often the right one. */
  sameName: string | null;
  website: WebsiteInfo | null;
}) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const { name, ahead = 0, behind = 0, upstream, upstreamGone } = branch;
  const linked = upstream && !upstreamGone ? upstream : null;
  const details = [elsewhere && `open in ${elsewhere.name}`, ahead > 0 && `${ahead} to push`, behind > 0 && `${behind} to pull`].filter(Boolean).join(', ');
  return (
    <li className="row" aria-current={current ? 'true' : undefined}>
      <button
        type="button"
        className="row-main"
        title={current ? `${name} is the current branch` : elsewhere ? `Open the folder ${elsewhere.name}` : `Switch to ${name}`}
        disabled={busy}
        aria-disabled={current}
        onClick={() => {
          if (elsewhere) client.request('openWorktree', { path: elsewhere.path }).catch(report);
          else if (!current) void start({ type: 'switchBranch', branch: name });
        }}
      >
        <Icon name={current ? 'code:check' : elsewhere ? 'worktree' : 'branch'} />
        <span className="row-name">{name}</span>
        {details && <span className="row-detail">{details}</span>}
      </button>
      <span className="row-actions">
        {!current && !elsewhere && linked && behind > 0 && ahead === 0 && (
          <IconButton
            icon="pull"
            label={`Update ${name} without switching to it`}
            disabled={busy}
            onClick={() => void start({ type: 'updateBranch', branch: name })}
          />
        )}
        {website && <BranchLinks branch={branch} server={website.name} />}
        {!current && <CompareButton branch={branch} head={head} />}
        {!current && (
          <IconButton
            icon="merge"
            label={`Merge ${name} into the current branch`}
            disabled={busy}
            onClick={() => void start({ type: 'merge', source: name, strategy: 'auto' })}
          />
        )}
        {!current && !elsewhere && (
          <IconButton
            icon="worktree"
            label={`Open ${name} in its own folder`}
            disabled={busy}
            onClick={() => void start({ type: 'addWorktree', branch: name, create: false, folder: '' })}
          />
        )}
        {upstreams.length > 0 && (
          <IconButton
            icon="code:link"
            label={`Choose the remote branch for ${name}`}
            disabled={busy}
            onClick={() => void start({ type: 'setUpstream', branch: name, upstream: linked ?? sameName }, { upstreams })}
          />
        )}
        <IconButton
          icon="code:edit"
          label={`Rename ${name}`}
          disabled={busy}
          onClick={() => void start({ type: 'renameBranch', from: name, to: name })}
        />
        {!current && !elsewhere && (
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
