import { useEffect, useState } from 'react';
import type { CommitDetails, CommitSummary, Ref, RepoState, Signature, WebsiteInfo } from '../../../src/shared/types';
import { combinedMessage, currentVersion, fullDate, goBackMessage, partlyRevertedMessage, plural } from '../lib/format';
import { NOT_EDITABLE, type NotEditable } from '../lib/history';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { CommitNote } from './CommitNote';
import { FileList } from './FileList';
import { RefLabel } from './Graph';
import { Avatar } from './Avatar';
import { Icon, IconButton } from './Icon';
import { WebsiteButtons } from './Website';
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

  const edit = (line: CommitSummary[], stopHere = false) =>
    void start(
      {
        type: 'rebase',
        base: line.at(-1)!.parents[0] ?? null,
        items: line.map((item) => ({ commit: item.oid, action: stopHere && item.oid === oid ? ('edit' as const) : ('pick' as const) })).reverse(),
      },
      { commits: line },
    );
  const isHead = oid === repo.head.oid;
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
          <div className="button-row">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void start({ type: 'createBranch', name: '', startPoint: oid, checkout: true })}
            >
              <Icon name="branch" />
              New branch here
            </button>
            {commit.inHead ? (
              <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'revert', commit: oid })}>
                <Icon name="revert" />
                Revert commit
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void start({ type: 'cherryPick', commit: oid })}
              >
                <Icon name="copy-commit" />
                Copy to {repo.head.branch ?? 'the current commit'}
              </button>
            )}
            {editable && (
              <button type="button" className="secondary" disabled={busy} onClick={() => edit(editable)}>
                <Icon name="edit-commits" />
                {isHead ? 'Edit commit' : `Edit from here (${editable.length} commits)`}
              </button>
            )}
            {isHead && (
              <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'uncommit' })}>
                <Icon name="undo" />
                Take back commit
              </button>
            )}
          </div>
          <details>
            <summary>More actions</summary>
            <div className="button-row">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void start({ type: 'createTag', name: '', commit: oid, message: '' })}
              >
                <Icon name="code:tag" />
                Tag this commit
              </button>
              {editable && commit.files.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void start(
                      {
                        type: 'splitCommit',
                        commit: oid,
                        paths: [],
                        first: '',
                        second: [commit.subject, commit.body].filter(Boolean).join('\n\n'),
                      },
                      { files: commit.files },
                    )
                  }
                >
                  <Icon name="split-commit" />
                  Split this commit
                </button>
              )}
              {commit.files.length > 1 && (
                <button
                  type="button"
                  className="secondary"
                  title={commit.inHead ? 'Takes back what this commit did, but only in the files you choose' : 'Makes the same changes, but only in the files you choose'}
                  disabled={busy}
                  onClick={() =>
                    void start(
                      {
                        type: 'pickFiles',
                        commit: oid,
                        paths: [],
                        reverse: commit.inHead,
                        as: 'commit',
                        message: commit.inHead ? partlyRevertedMessage(commit) : [commit.subject, commit.body].filter(Boolean).join('\n\n'),
                      },
                      { files: commit.files },
                    )
                  }
                >
                  <Icon name={commit.inHead ? 'revert' : 'copy-commit'} />
                  {commit.inHead ? 'Revert only some files' : 'Copy only some files'}
                </button>
              )}
              {editable && !isHead && (
                <button
                  type="button"
                  className="secondary"
                  title="Goes back to this commit so that you can change its files, and then builds the newer ones again"
                  disabled={busy}
                  onClick={() => edit(editable, true)}
                >
                  <Icon name="code:debug-pause" />
                  Stop here to change files
                </button>
              )}
              {commit.inHead && !isHead && (
                <button
                  type="button"
                  className="secondary"
                  title="Turns this commit and every newer one into a single commit"
                  disabled={busy}
                  onClick={() => void start({ type: 'combineCommits', commit: oid, message: combinedMessage(commit, editable) })}
                >
                  <Icon name="combine-commits" />
                  Combine from here to now
                </button>
              )}
              {sinceThen && sinceThen.length > 1 && (
                <button
                  type="button"
                  className="secondary"
                  title="Takes back this commit and newer ones, with new commits that do the opposite"
                  disabled={busy}
                  onClick={() => void start({ type: 'revertCommits', commits: sinceThen.map((item) => item.oid) }, { commits: sinceThen })}
                >
                  <Icon name="revert" />
                  Revert from here to now
                </button>
              )}
              {commit.inHead && !isHead && (
                <button
                  type="button"
                  className="secondary"
                  title="Makes your files the same as here, with a new commit"
                  disabled={busy}
                  onClick={() => void start({ type: 'goBack', commit: oid, message: goBackMessage(commit) })}
                >
                  <Icon name="code:history" />
                  Go back to this version
                </button>
              )}
              {commit.inHead && !isHead && !commit.published && repo.head.branch && repo.remotes.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  title="Uploads this commit and older ones, and keeps newer ones on your computer"
                  disabled={busy}
                  onClick={() => void start({ type: 'push', force: false, upTo: oid })}
                >
                  <Icon name="push" />
                  Push up to here
                </button>
              )}
              {(editable || isHead) && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void start({ type: 'changeAuthor', commit: oid, name: '', email: '', newer: false }, { commits: editable ?? [commit] })
                  }
                >
                  <Icon name="code:account" />
                  Change the author
                </button>
              )}
              {commit.inHead && repo.head.branch && commit.parents.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  title="Moves this commit and every newer one"
                  disabled={busy}
                  onClick={() => void start({ type: 'moveCommits', commit: oid, name: '' })}
                >
                  <Icon name="branch" />
                  Move to a new branch
                </button>
              )}
              {commit.parents.length < 2 && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  title="A file that someone else can add to their copy of the project"
                  onClick={() => void client.request('savePatch', { source: { last: oid, after: null } }).catch(report)}
                >
                  <Icon name="code:export" />
                  Save as a patch
                </button>
              )}
              {website?.available && <WebsiteButtons target={{ kind: 'commit', commit: oid }} name={website.name} />}
              <button
                type="button"
                className="secondary"
                disabled={busy}
                title="All files as they were at this commit, without the history"
                onClick={() => void client.request('saveArchive', { commit: oid }).catch(report)}
              >
                <Icon name="code:file-zip" />
                Save as a zip file
              </button>
              {commit.inHead && !isHead && repo.staged.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void start({ type: 'addToCommit', commit: oid })}
                >
                  <Icon name="add-to-commit" />
                  Add staged changes to it
                </button>
              )}
              <button
                type="button"
                className="secondary"
                title="Finds text in the files as they were at this commit"
                onClick={() => void client.request('openSearch', { version: oid }).catch(report)}
              >
                <Icon name="code:search" />
                Search its files
              </button>
              {!isHead && currentVersion(repo.head) && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    const left = currentVersion(repo.head);
                    if (left) void client.request('openCompare', { left, right: oid }).catch(report);
                  }}
                >
                  <Icon name="code:git-compare" />
                  Compare with {repo.head.branch ?? 'the current commit'}
                </button>
              )}
              {repo.head.branch && !isHead && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void start({ type: 'moveBranch', commit: oid, keep: 'uncommitted' })}
                >
                  <Icon name="move-branch" />
                  Move {repo.head.branch} here
                </button>
              )}
              {commit.inHead && !isHead && !repo.bisect && (
                <button
                  type="button"
                  className="secondary"
                  title="Use this when it worked at this commit and is broken now"
                  disabled={busy}
                  onClick={() => void start({ type: 'bisectStart', good: oid })}
                >
                  <Icon name="find-broken" />
                  Find what broke after this
                </button>
              )}
              {expert && !isHead && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void start({ type: 'checkoutCommit', commit: oid })}
                >
                  <Icon name="code:location" />
                  Go to commit
                </button>
              )}
            </div>
          </details>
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
