import { useState } from 'react';
import { forkChoice } from '../../../src/shared/fork';
import type { Ref, RepoState, WebsiteInfo } from '../../../src/shared/types';
import { BRANCH_ACTIONS, branchAction, branchContext, type BranchFacts, branchFacts, namesOnRemote, withoutRemote } from '../lib/branchActions';
import { useClient } from '../lib/host';
import { useMenu } from '../lib/menu';
import { useOperations } from '../lib/operations';
import { Count } from './Count';
import { Icon, IconButton } from './Icon';

const FILTER_FROM = 8;
const LOCAL_BUTTONS = ['update', 'openWebsite', 'copyLink', 'compare', 'merge', 'worktree', 'setUpstream', 'rename', 'delete'];
const REMOTE_BUTTONS = ['openWebsite', 'copyLink', 'compare', 'merge', 'deleteRemote'];

export function Branches({ repo, expert, website }: { repo: RepoState; expert: boolean; website: WebsiteInfo | null }) {
  const client = useClient();
  const { start, busy, report, explain } = useOperations();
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
  const fork = forkChoice(repo);
  const onRemote = namesOnRemote(repo);
  const factsOf = (ref: Ref) => branchFacts(repo, ref, { website, onRemote, chooseUpstream: expert });
  const tools = { client, start, report };

  useMenu((chosen, { ref }) => {
    const action = BRANCH_ACTIONS.find((candidate) => `branch.${candidate.id}` === chosen);
    if (!action || (busy && !action.whileBusy)) return;
    const branch = all.find((candidate) => candidate.fullName === ref);
    if (!branch) return explain('That branch isn’t there anymore.');
    const facts = factsOf(branch);
    if (!action.applies(facts)) {
      return explain('That isn’t possible for this branch anymore.', 'Right-click it again to see what you can do.');
    }
    action.run(facts, tools);
  });

  return (
    <section aria-label="Branches" data-vscode-context={JSON.stringify({ gitplexRoot: repo.root })}>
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
          <LocalBranch key={ref.fullName} facts={factsOf(ref)} />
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
            {remote.map((ref) => {
              const facts = factsOf(ref);
              return (
                <li key={ref.fullName} className="row" data-vscode-context={JSON.stringify(branchContext(facts))}>
                  <button
                    type="button"
                    className="row-main"
                    title={`Work on ${ref.name}`}
                    disabled={busy}
                    onClick={() => branchAction('track').run(facts, tools)}
                  >
                    <Icon name="remote" />
                    <span className="row-name">{ref.name}</span>
                  </button>
                  <RowActions facts={facts} buttons={REMOTE_BUTTONS} />
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </section>
  );
}

function RowActions({ facts, buttons }: { facts: BranchFacts; buttons: readonly string[] }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  return (
    <span className="row-actions">
      {buttons
        .map(branchAction)
        .filter((action) => action.applies(facts))
        .map((action) => (
          <IconButton
            key={action.id}
            icon={action.icon}
            label={action.label(facts)}
            disabled={busy && !action.whileBusy}
            onClick={() => action.run(facts, { client, start, report })}
          />
        ))}
    </span>
  );
}

function LocalBranch({ facts }: { facts: BranchFacts }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const { branch, current, elsewhere } = facts;
  const { name, ahead = 0, behind = 0 } = branch;
  const details = [elsewhere && `open in ${elsewhere.name}`, ahead > 0 && `${ahead} to push`, behind > 0 && `${behind} to pull`].filter(Boolean).join(', ');
  return (
    <li className="row" aria-current={current ? 'true' : undefined} data-vscode-context={JSON.stringify(branchContext(facts))}>
      <button
        type="button"
        className="row-main"
        title={current ? `${name} is the current branch` : elsewhere ? `Open the folder ${elsewhere.name}` : `Switch to ${name}`}
        disabled={busy}
        aria-disabled={current}
        onClick={() => {
          if (elsewhere) client.request('openWorktree', { path: elsewhere.path }).catch(report);
          else if (!current) branchAction('switch').run(facts, { client, start, report });
        }}
      >
        <Icon name={current ? 'code:check' : elsewhere ? 'worktree' : 'branch'} />
        <span className="row-name">{name}</span>
        {details && <span className="row-detail">{details}</span>}
      </button>
      <RowActions facts={facts} buttons={LOCAL_BUTTONS} />
    </li>
  );
}
