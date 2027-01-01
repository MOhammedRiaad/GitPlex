import { useEffect, useState } from 'react';
import type { CommitDetails, CommitSummary, Ref, RepoState, Signature, WebsiteInfo } from '../../../src/shared/types';
import { COMMIT_ACTIONS, type CommitData } from '../lib/commitActions';
import { fullDate, plural } from '../lib/format';
import { NOT_EDITABLE, type NotEditable } from '../lib/history';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { CommitNote } from './CommitNote';
import { FileList } from './FileList';
import { RefLabel } from './Graph';
import { Avatar } from './Avatar';
import { Icon, IconButton } from './Icon';
import { Whereabouts } from './Whereabouts';

/** The selected commit: its message, its files, and what can be done with it. */
export function CommitPanel({
  oid,
  repo,
  website,
  refs,
  expert,
  lane,
  editable,
  notEditable,
  sinceThen,
  onClose,
  onFileHistory,
}: {
  oid: string;
  repo: RepoState;
  website: WebsiteInfo | null;
  refs: Ref[];
  expert: boolean;
  /** Color of the lane this commit is on. */
  lane: number;
  /** This commit and the newer ones, newest first, when they can be edited. */
  editable: CommitSummary[] | null;
  /** Why not, when that’s known. */
  notEditable: NotEditable | null;
  /** The same with merges, and without what came in through them. */
  sinceThen: CommitSummary[] | null;
  onClose: () => void;
  onFileHistory: (path: string) => void;
}) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const [commit, setCommit] = useState<CommitDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    client.request('getCommit', { oid }).then(
      (details) => {
        if (!current) return;
        setCommit(details);
        setError(null);
      },
      (reason: unknown) => current && setError(reason instanceof Error ? reason.message : String(reason)),
    );
    return () => {
      current = false;
    };
  }, [client, oid, repo.head.oid, repo.notes]);

  const data: CommitData | null = commit && {
    repo,
    oid,
    commit,
    details: commit,
    parents: commit.parents.length,
    inHead: commit.inHead,
    editable: editable !== null,
    line: editable,
    sinceThen,
    sinceCount: sinceThen?.length ?? 0,
    files: commit.files.length,
    published: commit.published,
    expert,
    website: website?.available === true,
    server: website?.name ?? null,
  };
  const buttons = (main: boolean) =>
    data &&
    COMMIT_ACTIONS.filter((action) => (action.main === true) === main && action.applies(data)).map((action) => (
      <button
        key={action.id}
        type="button"
        className="secondary"
        title={action.title?.(data)}
        disabled={busy && !action.whileBusy}
        onClick={() => action.run(data, { client, start, report })}
      >
        <Icon name={typeof action.icon === 'function' ? action.icon(data) : action.icon} />
        {action.label(data)}
      </button>
    ));
  const branches = refs.filter((ref) => ref.kind !== 'tag' && !(ref.kind === 'local' && ref.name === repo.head.branch));
  return (
    <aside className="commit-panel" aria-label="Commit details">
      <div className="title-row">
        <h2>{commit ? commit.subject || '(no message)' : error ? 'Commit' : 'Loading…'}</h2>
        <IconButton icon="code:close" label="Close details" onClick={onClose} />
      </div>
      {error && <p role="alert" className="hint">{error}</p>}
      {commit && (
        <>
          {commit.body && <p className="commit-body">{commit.body}</p>}
          <div className="byline">
            <Avatar name={commit.author} email={commit.email} />
            <dl>
              <dt className="visually-hidden">Author</dt>
              <dd title={commit.email}>{commit.author}</dd>
              <dt className="visually-hidden">Date</dt>
              <dd className="hint">{fullDate(commit.date)}</dd>
            </dl>
            <code title={commit.oid}>
              <span className="visually-hidden">Commit ID </span>
              {commit.oid.slice(0, 7)}
            </code>
          </div>
          {commit.signature && <SignatureNote signature={commit.signature} />}
          <CommitNote commit={commit} repo={repo} expert={expert} />
          {commit.inHead && !editable && (commit.parents.length > 1 || notEditable) && (
            <p className="hint">{NOT_EDITABLE[commit.parents.length > 1 ? 'merge' : notEditable!]}</p>
          )}
          <div className="button-row">{buttons(true)}</div>
          <details>
            <summary>More actions</summary>
            <div className="button-row">{buttons(false)}</div>
          </details>
          {!expert && <p className="hint">Hold {navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} or Shift and click to select several commits.</p>}
          <Whereabouts oid={oid} refs={refs} />
          {branches.length > 0 && (
            <ul className="file-list" aria-label="Branches at this commit">
              {branches.map((ref) => (
                <li key={ref.fullName} className="row">
                  <span className="row-main">
                    <RefLabel name={ref.name} kind={ref.kind} current={false} lane={lane} />
                  </span>
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    aria-label={`Switch to ${ref.name}`}
                    onClick={() =>
                      void start(
                        ref.kind === 'local'
                          ? { type: 'switchBranch', branch: ref.name }
                          : { type: 'trackBranch', remoteBranch: ref.name },
                      )
                    }
                  >
                    Switch
                  </button>
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    aria-label={`Merge ${ref.name} into the current branch`}
                    onClick={() => void start({ type: 'merge', source: ref.name, strategy: 'auto' })}
                  >
                    Merge
                  </button>
                </li>
              ))}
            </ul>
          )}
          <h3>{plural(commit.files.length, 'file')} changed</h3>
          <FileList
            label="Changed files"
            files={commit.files}
            actions={[
              { icon: 'code:history', verb: 'Show history of', run: (file) => onFileHistory(file.path) },
              {
                icon: 'code:insert',
                verb: 'Get this version of',
                run: (file) => void start({ type: 'takeVersion', commit: oid, paths: [file.path] }),
                applies: (file) => file.kind !== 'deleted',
              },
              {
                icon: 'code:eraser',
                verb: 'Remove',
                ending: 'from the history',
                run: (file) => void start({ type: 'removeFromHistory', path: file.path, ignore: true }),
              },
            ]}
            onOpen={(file) =>
              void client.request('openDiff', {
                path: file.path,
                commit: oid,
                ...(file.origPath ? { origPath: file.origPath } : {}),
              })
            }
          />
        </>
      )}
    </aside>
  );
}

function SignatureNote({ signature: { status, signer } }: { signature: Signature }) {
  const by = signer ? ` by ${signer}` : '';
  const text = {
    good: `Signed${by}.`,
    bad: 'The signature doesn’t match. Someone may have changed this commit.',
    expired: `Signed${by}, with a key that expired or was withdrawn.`,
    unchecked: 'Signed. This computer can’t check the signature.',
  }[status];
  return (
    <p className={`signature signature-${status}`}>
      <Icon name={status === 'good' ? 'code:verified' : status === 'bad' ? 'code:error' : 'code:unverified'} />
      <span>{text}</span>
    </p>
  );
}
