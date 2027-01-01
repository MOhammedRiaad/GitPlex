import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { formatCommand } from '../../../src/shared/quote';
import type { DiffSide } from '../../../src/shared/protocol';
import type { FileChange, LineSide, Mode, Person, RepoState, StoppedCommit, WebsiteInfo } from '../../../src/shared/types';
import { ignoreChoices } from '../../../src/shared/ignoreChoices';
import { describeSync, plural } from '../lib/format';
import { type Action, compareSides } from '../lib/actions';
import { useEditCommits } from '../lib/editCommits';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { Bisect } from './Bisect';
import { Branches } from './Branches';
import { type FileAction, FileList } from './FileList';
import { Conflicts } from './Conflicts';
import { CoAuthors } from './CoAuthors';
import { Count } from './Count';
import { FindAction } from './FindAction';
import { Icon, IconButton } from './Icon';
import { ProjectHealth, useHealth } from './ProjectHealth';
import { Recover } from './Recover';
import { Stashes } from './Stashes';
import { SyncTrack } from './SyncTrack';
import { Tags } from './Tags';
import { StartPullRequest, useWebsite } from './Website';
import { Worktrees } from './Worktrees';

export function Sidebar({ repo, mode, repositoryCount }: { repo: RepoState; mode: Mode; repositoryCount: number }) {
  const beginner = mode === 'beginner';
  const find = useFindAction(repo, mode);
  // Asked for once, because every answer takes several Git commands.
  const website = useWebsite(repo);
  return (
    <main className="sidebar">
      <Header repo={repo} repositoryCount={repositoryCount} beginner={beginner} website={website} onFind={find.open} />
      {find.hint && (
        <section className="action-hint" aria-label="Next step">
          <p role="status">
            <Icon name="code:lightbulb" /> {find.hint}
          </p>
          <button type="button" className="link" onClick={find.closeHint}>
            Close
          </button>
        </section>
      )}
      {find.dialog}
      {repo.inProgress && <InProgress repo={repo} />}
      <Bisect repo={repo} beginner={beginner} />
      {/* A merge ends with a commit of your own, and a rebase can stop for more. The others have their own button to finish. */}
      {(repo.inProgress === null || repo.inProgress === 'merge' || repo.editing) && !repo.bisect && !repo.damaged && (
        <CommitBox repo={repo} beginner={beginner} />
      )}
      <Missing repo={repo} />
      <Conflicts repo={repo} beginner={beginner} />
      <Changes repo={repo} beginner={beginner} />
      <Kept repo={repo} beginner={beginner} />
      <Stashes repo={repo} beginner={beginner} />
      <Branches repo={repo} expert={!beginner} website={website} />
      <Tags repo={repo} />
      <Worktrees repo={repo} beginner={beginner} />
      <Recover repo={repo} />
      <footer>
        <div className="footer-links">
          <SetupLink sparse={repo.sparse} shallow={repo.shallow} />
          {!beginner && <PatchLink />}
        </div>
        <ModeSwitch mode={mode} />
      </footer>
    </main>
  );
}

/** The list of everything there is to do, and what to say once something is chosen. */
function useFindAction(repo: RepoState, mode: Mode) {
  const client = useClient();
  const { start, report } = useOperations();
  const editCommits = useEditCommits(repo);
  const [showing, setShowing] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const open = useCallback(() => {
    // Another dialog is asking something already.
    if (document.querySelector('dialog[open]')) return;
    opener.current = document.activeElement as HTMLElement | null;
    setShowing(true);
  }, []);
  useEffect(() => client.onFind(open), [client, open]);

  const close = () => {
    setShowing(false);
    const back = opener.current;
    if (back?.isConnected && back !== document.body) back.focus();
    else document.querySelector<HTMLElement>('[data-find-button]')?.focus();
  };

  const choose = (action: Action) => {
    close();
    setHint(null);
    const choice = action.choose(repo, mode);
    if (choice.kind === 'start') void start(choice.operation, choice.lists);
    else if (choice.kind === 'open') void choice.open(client).catch(report);
    else if (choice.kind === 'editCommits') editCommits();
    else {
      setHint(choice.instruction);
      if (choice.place.view === 'graph') void client.request('openGraph', {}).catch(report);
      else if (choice.place.view === 'setup') void client.request('openSetup', {}).catch(report);
      else if (choice.place.view === 'compare') void client.request('openCompare', compareSides(repo)).catch(report);
      else if (choice.place.view === 'sidebar') showSection(choice.place.section);
    }
  };

  return {
    open,
    hint,
    closeHint: () => setHint(null),
    dialog: showing && <FindAction repo={repo} mode={mode} onChoose={choose} onClose={close} />,
  };
}

/** Moves to a part of the sidebar, and opens it when it’s closed. */
function showSection(label: string) {
  const section = document.querySelector<HTMLElement>(`.sidebar section[aria-label="${label}"]`);
  if (!section) return;
  const details = section.querySelector<HTMLDetailsElement>(':scope > details');
  if (details) details.open = true;
  section.tabIndex = -1;
  section.scrollIntoView?.({ block: 'nearest' });
  section.focus();
}

function Header({
  repo,
  repositoryCount,
  beginner,
  website,
  onFind,
}: {
  repo: RepoState;
  repositoryCount: number;
  beginner: boolean;
  website: WebsiteInfo | null;
  onFind: () => void;
}) {
  const client = useClient();
  const { start, busy } = useOperations();
  const { head, remotes, undo, redo } = repo;
  const hasRemote = remotes.length > 0;
  const [health, setHealth] = useHealth();
  const published = head.upstream !== null && !head.upstreamGone;
  // Pulling would bring back what the user changed, and a normal push doesn’t work.
  const rewritten = published && head.behind > 0 && head.replaced === head.behind;
  const dropped = published && !rewritten && head.behind > 0 && head.dropped !== undefined;
  const remote = repo.refs.find((ref) => ref.kind === 'remote' && ref.name === head.upstream);
  return (
    <header>
      <div className="title-row">
        <h1 title={repo.root}>{repo.name}</h1>
        {repositoryCount > 1 && (
          <button type="button" className="link" onClick={() => void client.request('selectRepository', {})}>
            Change
          </button>
        )}
        <button type="button" className="link" onClick={() => void client.request('openGraph', {})}>
          <Icon name="graph" />
          Commit graph
        </button>
      </div>
      <button type="button" className="secondary wide" data-find-button onClick={onFind}>
        <Icon name="code:search" />
        Find an action
      </button>
      <SyncTrack head={head} hasRemote={hasRemote} />
      {/* The search explains where you are. */}
      {/* A rebase leaves the branch for a while, and says so itself. */}
      {!repo.bisect && !repo.damaged && !(repo.inProgress === 'rebase' && head.branch === null) && (
        <p className="hint">{head.oid ? describeSync(head, hasRemote) : 'No commits yet. Stage some files to make the first one.'}</p>
      )}
      {remote && head.branch && head.ahead > 0 && head.behind > 0 && (
        <div className="button-row">
          <button
            type="button"
            className="link"
            onClick={() => {
              const [mine, theirs] = [`refs/heads/${head.branch}`, remote.fullName];
              // The older version goes first.
              void client.request('openCompare', { ...(rewritten ? { left: theirs, right: mine } : { left: mine, right: theirs }), commits: rewritten || dropped });
            }}
          >
            {rewritten || dropped ? 'See what changed' : 'See what’s different'}
          </button>
          {dropped && head.dropped === head.ahead && (
            <button type="button" className="link" disabled={busy} onClick={() => void start({ type: 'moveBranch', commit: remote.oid, keep: 'uncommitted' })}>
              Use the remote’s version
            </button>
          )}
        </div>
      )}
      {repo.damaged && (
        <section className="health-note" aria-label="Damaged branch">
          <p className="setup-problem">
            <Icon name="code:error" />
            <span>“{head.branch}” has lost its place in the history, so it looks empty. Your files are still there. You can commit again once this is repaired.</span>
          </p>
          <ProjectHealth busy={busy} />
        </section>
      )}
      {!repo.damaged && health && health.fixed.length > 0 && (
        <section className="health-note" aria-label="After the repair">
          <ProjectHealth busy={busy} />
          <button type="button" className="link" onClick={() => setHealth(null)}>
            Close
          </button>
        </section>
      )}
      {!hasRemote && head.oid && !repo.bisect && (
        <button
          type="button"
          className="secondary wide"
          disabled={busy}
          onClick={() => void start({ type: 'addRemote', name: 'origin', url: '' })}
        >
          <Icon name="remote" />
          Connect to a remote
        </button>
      )}
      {hasRemote && (
        <div className="sync-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            title="Check the remote for new commits"
            onClick={() => void start({ type: 'fetch', prune: !beginner })}
          >
            <Icon name="fetch" />
            Fetch
          </button>
          <button
            type="button"
            className={head.behind > 0 && published && !rewritten ? 'secondary waiting' : 'secondary'}
            disabled={busy || !published}
            title="Get new commits from the remote"
            onClick={() => void start({ type: 'pull', strategy: 'merge' })}
          >
            <Icon name="pull" />
            Pull{head.behind > 0 && <Count value={head.behind} />}
          </button>
          <button
            type="button"
            className={(head.ahead > 0 && !rewritten) || !published ? 'secondary waiting' : 'secondary'}
            disabled={busy || !head.branch || !head.oid}
            title="Upload your commits to the remote"
            onClick={() => void start({ type: 'push', force: false })}
          >
            <Icon name="push" />
            {published ? 'Push' : 'Publish branch'}
            {published && head.ahead > 0 && <Count value={head.ahead} />}
          </button>
          {(rewritten || (!beginner && head.ahead > 0 && head.behind > 0)) && (
            <button
              type="button"
              className={rewritten ? 'secondary waiting' : 'secondary'}
              disabled={busy}
              onClick={() => void start({ type: 'push', force: true })}
            >
              <Icon name="force-push" />
              Force push
            </button>
          )}
        </div>
      )}
      {website?.request && repo.head.branch && <StartPullRequest branch={repo.head.branch} request={website.request} />}
      <div className="undo-row">
        <button
          type="button"
          className="undo-button"
          disabled={busy || !undo}
          title={undo ? `Undo ${undo.label}` : 'Nothing to undo'}
          onClick={() => void start({ type: 'undo' })}
        >
          <Icon name="undo" />
          <span>{undo ? `Undo: ${undo.label}` : 'Nothing to undo'}</span>
        </button>
        {redo && (
          <IconButton
            icon="redo"
            label={`Redo: ${redo.label}`}
            disabled={busy}
            onClick={() => void start({ type: 'redo' })}
          />
        )}
      </div>
    </header>
  );
}

/** Without these folders the project often doesn’t work, and nothing else says why. */
function Missing({ repo: { missingSubmodules: paths } }: { repo: RepoState }) {
  const { start, busy } = useOperations();
  if (paths.length === 0) return null;
  return (
    <section aria-label="Missing repositories">
      <p>
        {paths.length === 1 ? `The folder “${paths[0]}” is` : `${paths.length} folders are`} empty, because{' '}
        {paths.length === 1 ? 'it holds another repository that isn’t' : 'they hold other repositories that aren’t'} downloaded yet.
      </p>
      <button
        type="button"
        className="secondary wide"
        disabled={busy}
        onClick={() => void start({ type: 'updateSubmodules', paths, latest: false })}
      >
        <Icon name="submodule" />
        Download {paths.length === 1 ? 'it' : 'them'}
      </button>
    </section>
  );
}

function SetupLink({ sparse, shallow }: { sparse: boolean; shallow: boolean }) {
  const client = useClient();
  const { start, busy } = useOperations();
  return (
    <>
      <button type="button" className="link" onClick={() => void client.request('openSetup', {})}>
        <Icon name="code:settings-gear" />
        Project setup
      </button>
      <button type="button" className="link" onClick={() => void client.request('openActivity', {})}>
        <Icon name="code:graph" />
        Project activity
      </button>
      {sparse && <p className="hint">Only some folders of this project are on your disk. You can change that in the setup.</p>}
      {shallow && (
        <p className="hint">
          Older commits aren’t on your computer.{' '}
          <button type="button" className="link" disabled={busy} onClick={() => void start({ type: 'getFullHistory', branches: true })}>
            Get the full history
          </button>
        </p>
      )}
    </>
  );
}

function PatchLink() {
  const client = useClient();
  const { busy, report } = useOperations();
  return (
    <button type="button" className="link" disabled={busy} onClick={() => void client.request('choosePatch', {}).catch(report)}>
      <Icon name="code:diff" />
      Apply a patch
    </button>
  );
}

/** While a rebase waits for changes to a commit. */
function Editing({ repo, editing }: { repo: RepoState; editing: StoppedCommit }) {
  const { start, busy } = useOperations();
  const step = repo.sides?.step;
  return (
    <section className="banner" aria-label="Changing a commit">
      <p>
        <strong>
          <Icon name="code:debug-pause" /> Stopped at “{editing.subject || '(no message)'}”.
        </strong>{' '}
        {step && step.total > 1 && `That’s commit ${step.current} of ${step.total}. `}
        {editing.moved
          ? 'You made another commit since. Commit your other changes too, then continue.'
          : 'Change your files now. When you continue, the changes go into this commit. Stage new files first.'}
      </p>
      <div className="button-row">
        <button type="button" className="primary" disabled={busy} onClick={() => void start({ type: 'continue' })}>
          Continue
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'abort' })}>
          Abort rebase
        </button>
      </div>
    </section>
  );
}

/** Files whose changes stay out of commits. Git doesn’t list them, so nothing else would remind anyone. */
function Kept({ repo: { kept }, beginner }: { repo: RepoState; beginner: boolean }) {
  const client = useClient();
  const { start, busy } = useOperations();
  if (kept.length === 0) return null;
  return (
    <Group title="Kept to yourself" count={kept.length} hint={beginner && 'Git leaves your changes to these files alone. They stay on this computer.'}>
      <FileList
        label="Files kept to yourself"
        files={kept.map((path) => ({ path, kind: 'modified' }))}
        onOpen={({ path }) => void client.request('openDiff', { path, side: 'unstaged' })}
        actions={[
          {
            icon: 'code:unlock',
            verb: 'Show your changes to',
            ending: 'again',
            run: ({ path }) => void start({ type: 'keepToYourself', path, keep: false }),
          },
        ]}
        disabled={busy}
      />
    </Group>
  );
}

function InProgress({ repo }: { repo: RepoState }) {
  const { start, busy } = useOperations();
  const left = repo.conflicted.length;
  const { inProgress, sides } = repo;
  const step = sides?.step;
  const more = step !== undefined && step.current < step.total;
  if (repo.editing) return <Editing repo={repo} editing={repo.editing} />;
  return (
    <section className="banner" aria-label={`${repo.inProgress} in progress`}>
      <p>
        <strong>
          <Icon name="code:warning" /> A {repo.inProgress} is in progress.
        </strong>{' '}
        {step && `It’s at commit ${step.current} of ${step.total}, ${sides!.theirs}. `}
        {left > 0
          ? `${plural(left, 'file')} ${left === 1 ? 'needs' : 'need'} your decision below.`
          : `All conflicts are resolved. ${more ? 'Continue' : 'Finish'} when you’re ready.`}
        {repo.aside && ' The changes you had before are put aside, and come back when you finish or abort.'}
      </p>
      <div className="button-row">
        <button
          type="button"
          className="primary"
          disabled={busy || left > 0}
          onClick={() => void start({ type: 'continue' })}
        >
          {more ? 'Continue' : 'Finish'} {inProgress}
        </button>
        {inProgress !== 'merge' && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'skip' })}>
            Skip this commit
          </button>
        )}
        <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'abort' })}>
          Abort {repo.inProgress}
        </button>
      </div>
    </section>
  );
}

function CommitBox({ repo, beginner }: { repo: RepoState; beginner: boolean }) {
  const client = useClient();
  const { start, busy } = useOperations();
  const [message, setMessage] = useState(() => client.loadDraft(repo.root));
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const [amend, setAmend] = useState(false);
  const [skipHooks, setSkipHooks] = useState(false);
  const [coAuthors, setCoAuthors] = useState<Person[]>([]);
  const skipping = skipHooks && !beginner;
  const { value: template } = useLoaded(() => client.request('getTemplate', {}), repo.root);

  const canAmend = !beginner && repo.head.oid !== null && (repo.inProgress === null || repo.editing !== undefined);
  const amending = amend && canAmend;
  const all = repo.staged.length === 0 && repo.unstaged.length > 0 && !amending;
  const hasChanges = repo.staged.length > 0 || repo.unstaged.length > 0 || amending;
  const ready = hasChanges && repo.conflicted.length === 0 && (message.trim() !== '' || amending);

  const update = (text: string) => {
    setMessage(text);
    client.saveDraft(text, repo.root);
  };
  const offersEmpty = !beginner && repo.head.oid !== null && repo.inProgress === null && repo.staged.length === 0 && !amending;
  const commit = async (empty = false) => {
    if (busy || (empty ? message.trim() === '' : !ready)) return;
    const result = await start({
      type: 'commit',
      message,
      amend: amending,
      all: all && !empty,
      ...(skipping ? { skipHooks: true } : {}),
      ...(coAuthors.length > 0 ? { coAuthors } : {}),
      ...(empty ? { empty } : {}),
    });
    if (result?.status !== 'done') return;
    update('');
    setAmend(false);
    setSkipHooks(false);
    setCoAuthors([]);
  };

  const subject = message.trim().split('\n')[0]!;
  const preview = [
    ...(all ? ['git add --all'] : []),
    formatCommand([
      'commit',
      ...(amending ? ['--amend'] : []),
      ...(skipping ? ['--no-verify'] : []),
      ...(subject || !amending ? ['--message', subject || '…'] : ['--no-edit']),
    ]),
  ];
  return (
    <section aria-label="Commit">
      {repo.editing && <p className="hint">To add a separate commit after this one, commit here before you continue.</p>}
      <label htmlFor="commit-message">Commit message</label>
      <textarea
        id="commit-message"
        ref={messageRef}
        // A template needs more room.
        rows={Math.min(10, Math.max(3, message.split('\n').length))}
        value={message}
        placeholder={amending ? 'Leave empty to keep the current message' : 'What did you change, and why?'}
        onChange={(event) => update(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void commit();
        }}
      />
      {template && message.trim() === '' && !amending && (
        <button
          type="button"
          className="link"
          onClick={() => {
            update(template);
            messageRef.current?.focus();
          }}
        >
          Start from the project’s template
        </button>
      )}
      <CoAuthors chosen={coAuthors} disabled={busy} onChange={setCoAuthors} />
      {canAmend && (
        <label className="checkbox">
          <input type="checkbox" checked={amend} onChange={(event) => setAmend(event.target.checked)} />
          Amend the last commit
        </label>
      )}
      {!beginner && (
        <label className="checkbox" title="Commits without running this project’s checks first">
          <input type="checkbox" checked={skipHooks} onChange={(event) => setSkipHooks(event.target.checked)} />
          Skip checks
        </label>
      )}
      <button type="button" className="primary wide" disabled={!ready || busy} onClick={() => void commit()}>
        <Icon name="commit" />
        {amending ? 'Amend commit' : all ? 'Stage all and commit' : 'Commit'}
      </button>
      {offersEmpty && (
        <>
          <button type="button" className="link" disabled={busy || message.trim() === '' || repo.conflicted.length > 0} onClick={() => void commit(true)}>
            <Icon name="commit" />
            Commit without changes
          </button>
          <p className="hint">A commit that changes no files, for starting an automatic build again. It needs a message.</p>
        </>
      )}
      {repo.staged.length > 0 && repo.head.oid && repo.inProgress === null && !amending && (
        <button
          type="button"
          className="link"
          disabled={busy}
          title="Put what you staged into a commit that’s already there"
          onClick={() => void start({ type: 'addToCommit', commit: '' })}
        >
          <Icon name="add-to-commit" />
          Add to an older commit
        </button>
      )}
      {repo.staged.length > 0 && repo.head.oid && repo.inProgress === null && !amending && (
        <button
          type="button"
          className="link"
          disabled={busy}
          title="Put each change into the commit that last changed the same lines"
          onClick={() => void start({ type: 'spreadChanges', pushed: false })}
        >
          <Icon name="code:list-tree" />
          Spread over older commits
        </button>
      )}
      {hasChanges && (
        <p className="command-preview">
          <span className="visually-hidden">Git command: </span>
          {preview.map((line) => (
            <code key={line} title={line}>
              {line}
            </code>
          ))}
        </p>
      )}
    </section>
  );
}

function Changes({ repo, beginner }: { repo: RepoState; beginner: boolean }) {
  const client = useClient();
  const { start, busy } = useOperations();
  const { staged, unstaged, conflicted } = repo;
  const paths = (files: FileChange[]) => files.map((file) => file.path);

  const openFrom = (side: DiffSide) => (file: FileChange) => {
    const origPath = file.origPath ? { origPath: file.origPath } : {};
    void client.request('openDiff', { path: file.path, side, ...origPath });
  };
  const stage: FileAction = { icon: 'code:add', verb: 'Stage', run: (f) => void start({ type: 'stage', paths: [f.path] }) };
  const unstage: FileAction = {
    icon: 'code:remove',
    verb: 'Unstage',
    run: (f) => void start({ type: 'unstage', paths: [f.path] }),
  };
  const chooseLines = (side: LineSide): FileAction => ({
    icon: 'choose-lines',
    verb: 'Choose lines in',
    run: ({ path }) => void client.request('openLines', { path, side }),
    applies: (file) => !file.submodule && file.kind !== 'typechange' && !file.path.endsWith('/'),
  });
  const discard: FileAction = {
    icon: 'discard-changes',
    verb: 'Discard changes in',
    run: (f) => void start({ type: 'discard', paths: [f.path] }),
  };
  const ignore: FileAction = {
    icon: 'code:eye-closed',
    verb: 'Ignore',
    run: ({ path }) => void start({ type: 'ignore', path, pattern: ignoreChoices(path)[0]?.pattern ?? '', shared: true }),
    applies: (file) => file.kind === 'untracked' && file.path !== '.gitignore',
  };
  const inStaged = new Set(paths(staged));
  const keep: FileAction = {
    icon: 'code:lock',
    verb: 'Keep changes to',
    ending: 'to yourself',
    run: ({ path }) => void start({ type: 'keepToYourself', path, keep: true }),
    applies: (file) => file.kind === 'modified' && !file.submodule && !inStaged.has(file.path) && !repo.sparse && !repo.inProgress && !repo.bisect,
  };

  if (staged.length + unstaged.length === 0) {
    if (conflicted.length > 0) return null;
    return (
      <section aria-label="Changes">
        <h2>Changes</h2>
        <p className="all-clear">
          <Icon name="code:pass" />
          No changes. Edit a file and it shows up here.
        </p>
      </section>
    );
  }
  return (
    <>
      {staged.length > 0 && (
        <Group
          title="Staged"
          count={staged.length}
          hint={beginner && 'These go into your next commit.'}
          actions={
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => void start({ type: 'unstage', paths: paths(staged) })}
            >
              Unstage all
            </button>
          }
        >
          <FileList
            label="Staged files"
            files={staged}
            onOpen={openFrom('staged')}
            actions={[chooseLines('staged'), unstage]}
            disabled={busy}
          />
        </Group>
      )}
      {unstaged.length > 0 && (
        <Group
          title="Not staged"
          count={unstaged.length}
          hint={beginner && 'Stage the ones you want in your next commit.'}
          actions={
            <>
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => void start({ type: 'stage', paths: paths(unstaged) })}
              >
                Stage all
              </button>
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => void start({ type: 'discard', paths: paths(unstaged) })}
              >
                Discard all
              </button>
            </>
          }
        >
          <FileList
            label="Files not staged"
            files={unstaged}
            onOpen={openFrom('unstaged')}
            actions={[chooseLines('unstaged'), ignore, keep, discard, stage]}
            disabled={busy}
          />
        </Group>
      )}
    </>
  );
}

function Group({
  title,
  count,
  hint,
  actions,
  children,
}: {
  title: string;
  count: number;
  hint?: string | false;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <div className="title-row">
        <h2>
          {title}
          <Count value={count} />
        </h2>
        {actions}
      </div>
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}

function ModeSwitch({ mode }: { mode: Mode }) {
  const client = useClient();
  const options = [
    { value: 'beginner', label: 'Beginner', icon: 'code:mortar-board', title: 'Explains each step and previews every action' },
    { value: 'expert', label: 'Expert', icon: 'code:rocket', title: 'More options, and previews only for risky actions' },
  ] as const;
  return (
    <div className="mode-switch" role="group" aria-label="Mode">
      {options.map(({ value, label, icon, title }) => (
        <button
          key={value}
          type="button"
          title={title}
          aria-pressed={mode === value}
          onClick={() => {
            if (mode !== value) void client.request('setMode', { mode: value });
          }}
        >
          <Icon name={icon} />
          {label}
        </button>
      ))}
    </div>
  );
}
