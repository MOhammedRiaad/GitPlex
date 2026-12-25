import type { RepoState, Worktree } from '../../../src/shared/types';
import { shortVersion } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { Count } from './Count';
import { Icon, IconButton } from './Icon';

/** The folders of this repository, when it has more than one. New ones start from a branch. */
export function Worktrees({ repo, beginner }: { repo: RepoState; beginner: boolean }) {
  const { start, busy } = useOperations();
  const { worktrees } = repo;
  if (worktrees.length === 0) return null;
  return (
    <section aria-label="Folders">
      <div className="title-row">
        <h2>
          Folders
          <Count value={worktrees.length} />
        </h2>
        <button
          type="button"
          className="link"
          disabled={busy}
          onClick={() => void start({ type: 'addWorktree', branch: '', create: true, folder: '' })}
        >
          <Icon name="worktree" />
          New folder
        </button>
      </div>
      {beginner && <p className="hint">Each folder has its own branch open, and they share one history.</p>}
      <ul className="file-list" aria-label="Folders of this repository">
        {worktrees.map((tree) => (
          <Folder key={tree.path} tree={tree} />
        ))}
      </ul>
    </section>
  );
}

function Folder({ tree }: { tree: Worktree }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const { name, path, current, main, missing } = tree;
  const branch = tree.branch ?? (tree.commit ? shortVersion(tree.commit) : 'no commits yet');
  return (
    <li className="row" aria-current={current ? 'true' : undefined}>
      <button
        type="button"
        className="row-main"
        title={current ? `${path} is open here` : `Open ${path} in a new window`}
        disabled={missing}
        aria-disabled={current}
        onClick={() => {
          if (!current) client.request('openWorktree', { path }).catch(report);
        }}
      >
        <Icon name={current ? 'code:check' : 'worktree'} />
        <span className="row-name">{name}</span>
        <span className="row-detail">{missing ? 'this folder is gone' : branch}</span>
      </button>
      {!current && !main && (
        <span className="row-actions">
          <IconButton
            icon="code:trash"
            label={`Remove folder ${name}`}
            disabled={busy}
            onClick={() => void start({ type: 'removeWorktree', path })}
          />
        </span>
      )}
    </li>
  );
}
