import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { KeepChanges, MergeStrategy, OperationPlan, OperationRequest, RepoState } from '../../../src/shared/types';
import { patchLines, timeAgo, versionName } from '../lib/format';
import { asCopied } from '../../../src/shared/visible';
import { notesText } from '../../../src/shared/releaseNotes';
import { ignoreChoices } from '../../../src/shared/ignoreChoices';
import { useClient } from '../lib/host';
import type { FormLists } from '../lib/operations';
import { AuthorForm, CleanUpForm, CopyForm, RevertForm } from './BranchForms';
import { CommitChoice } from './CommitChoice';
import { FileChoice, withFile } from './FileChoice';
import { Icon, type IconName } from './Icon';
import { useLongList } from './LongList';
import { RebaseEditor } from './RebaseEditor';
import { SplitForm } from './SplitForm';
import { startCommit, StartFrom } from './StartFrom';

interface Props {
  operation: OperationRequest;
  /** Whether there are choices to make. */
  form: boolean;
  /** Null for actions with a form, which are planned as the user fills it in. */
  plan: OperationPlan | null;
  /** What the form lists to choose from. */
  lists: FormLists;
  /** As it is now, also when that changed since the dialog opened. */
  repo: RepoState;
  outdated: boolean;
  expert: boolean;
  busy: boolean;
  onConfirm(operation: OperationRequest, plan: OperationPlan): void;
  onCancel(): void;
}

type Planning =
  | { status: 'planning' }
  | { status: 'planned'; plan: OperationPlan }
  | { status: 'refused'; problem: string; suggestion?: string | undefined };

const TITLES: Partial<Record<OperationRequest['type'], string>> = {
  createBranch: 'Create a branch',
  renameBranch: 'Rename a branch',
  deleteBranches: 'Clean up branches',
  setUpstream: 'Link to a remote branch',
  updateFork: 'Update a fork',
  copyCommits: 'Copy commits',
  revertCommits: 'Revert commits',
  removeFromHistory: 'Remove a file from the history',
  renameFile: 'Rename a file',
  getPullRequest: 'Get a pull request',
  bisectRun: 'Let a command find it',
  combineCommits: 'Combine commits',
  goBack: 'Go back to an earlier version',
  changeAuthor: 'Change the author',
  merge: 'Merge a branch',
  pull: 'Pull',
  stash: 'Stash your changes',
  applyStash: 'Bring back stashed changes',
  branchFromStash: 'Bring back a stash on a new branch',
  getFullHistory: 'Get the full history',
  rebase: 'Edit commits',
  splitCommit: 'Split a commit',
  addToCommit: 'Add changes to a commit',
  spreadChanges: 'Spread changes over older commits',
  moveCommits: 'Move commits to a new branch',
  applyPatch: 'Apply a patch',
  ignore: 'Ignore files',
  skipInBlame: 'Skip a commit when you look who changed something',
  bisectStart: 'Find the commit that broke something',
  addWorktree: 'Open a branch in its own folder',
  addSubmodule: 'Add a repository inside this one',
  trackLargeFiles: 'Store large files with Git LFS',
  addHook: 'Add a check',
  moveBranch: 'Move the branch to another commit',
  createTag: 'Tag a commit',
  deleteTag: 'Delete a tag',
  renameTag: 'Rename a tag',
  addRemote: 'Connect to a remote',
  editRemote: 'Change a remote',
};

const ICONS: Record<OperationRequest['type'], IconName> = {
  stage: 'code:add',
  unstage: 'code:remove',
  discard: 'discard-changes',
  stageLines: 'choose-lines',
  unstageLines: 'choose-lines',
  discardLines: 'discard-changes',
  commit: 'commit',
  uncommit: 'undo',
  splitCommit: 'split-commit',
  addToCommit: 'add-to-commit',
  spreadChanges: 'code:list-tree',
  moveCommits: 'move-branch',
  applyPatch: 'code:diff',
  ignore: 'code:eye-closed',
  skipInBlame: 'code:debug-step-over',
  takeVersion: 'code:insert',
  createBranch: 'branch',
  switchBranch: 'branch',
  trackBranch: 'branch',
  checkoutCommit: 'code:location',
  renameBranch: 'code:edit',
  deleteBranch: 'code:trash',
  deleteBranches: 'code:clear-all',
  updateBranch: 'pull',
  updateFork: 'code:repo-forked',
  setUpstream: 'code:link',
  merge: 'merge',
  moveBranch: 'move-branch',
  revert: 'revert',
  revertCommits: 'revert',
  pickFiles: 'copy-commit',
  removeFromHistory: 'code:eraser',
  fixLineEndings: 'code:whitespace',
  renameFile: 'code:edit',
  setRunnable: 'code:terminal',
  keepToYourself: 'code:lock',
  getPullRequest: 'code:git-pull-request',
  cherryPick: 'copy-commit',
  copyCommits: 'copy-commit',
  combineCommits: 'combine-commits',
  goBack: 'code:history',
  changeAuthor: 'code:account',
  rebase: 'edit-commits',
  stash: 'stash',
  applyStash: 'stash',
  dropStash: 'code:trash',
  takeStashed: 'code:insert',
  branchFromStash: 'branch',
  resolve: 'code:check',
  resolvePlaces: 'code:check',
  restoreFiles: 'code:history',
  bisectStart: 'find-broken',
  bisectMark: 'find-broken',
  bisectReset: 'find-broken',
  bisectRun: 'code:terminal',
  addWorktree: 'worktree',
  removeWorktree: 'code:trash',
  updateSubmodules: 'submodule',
  addSubmodule: 'submodule',
  removeSubmodule: 'code:trash',
  showFolders: 'code:folder-opened',
  showAllFolders: 'code:folder-opened',
  trackLargeFiles: 'code:file-media',
  untrackLargeFiles: 'code:file-media',
  downloadLargeFiles: 'code:file-media',
  addHook: 'code:checklist',
  toggleHook: 'code:checklist',
  startSigning: 'code:key',
  stopSigning: 'code:key',
  createTag: 'code:tag',
  deleteTag: 'code:trash',
  renameTag: 'code:edit',
  pushTag: 'push',
  pushAllTags: 'push',
  addRemote: 'remote',
  editRemote: 'remote',
  removeRemote: 'code:debug-disconnect',
  deleteRemoteBranch: 'code:trash',
  setIdentity: 'code:account',
  setPreference: 'code:settings',
  optimize: 'code:archive',
  forgetSolution: 'code:discard',
  forgetAllSolutions: 'code:trash',
  setNote: 'code:note',
  pushNotes: 'push',
  getNotes: 'fetch',
  deleteIgnored: 'code:trash',
  fetch: 'fetch',
  getFullHistory: 'fetch',
  pull: 'pull',
  push: 'push',
  continue: 'code:check',
  skip: 'code:debug-step-over',
  abort: 'code:circle-slash',
  undo: 'undo',
  redo: 'redo',
};

/** Shows what an action will do, lets the user adjust it, and asks for a yes. */
export function OperationDialog({ operation: initial, form, plan, lists, repo, outdated, expert, busy, onConfirm, onCancel }: Props) {
  const client = useClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [operation, setOperation] = useState(initial);
  const [planning, setPlanning] = useState<Planning>(plan ? { status: 'planned', plan } : { status: 'planning' });
  const [edited, setEdited] = useState(false);
  // Kept while the next plan is made, so that the checkbox for them doesn’t come and go.
  const [stacked, setStacked] = useState<string[]>([]);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // React focuses elements before the dialog opens, when they can't take focus yet. Without one that’s meant
    // to get it, the first one does, as browsers would do on their own.
    const first = element.querySelector<HTMLElement>('[data-initial-focus]') ?? element.querySelector<HTMLElement>('input, select, textarea, button:enabled');
    first?.focus();
    return () => {
      if (element.open && typeof element.close === 'function') element.close();
    };
  }, []);

  // A new plan from outside means the repository changed while this was open.
  useEffect(() => {
    if (plan) setPlanning({ status: 'planned', plan });
  }, [plan]);

  // The start of a new branch can move or go away while the form is open.
  const startsAt = operation.type === 'createBranch' ? startCommit(repo, operation.startPoint) : null;

  useEffect(() => {
    if (operation === initial && plan) return;
    let current = true;
    const timer = setTimeout(
      () => {
        client.request('plan', { operation }).then(
          (result) => {
            if (!current) return;
            setPlanning(
              result.ok
                ? { status: 'planned', plan: result.plan }
                : { status: 'refused', problem: result.problem, suggestion: result.suggestion },
            );
          },
          (error: Error) => current && setPlanning({ status: 'refused', problem: error.message }),
        );
      },
      // Looking through the whole history takes longer, so don’t do it for every letter.
      operation === initial ? 0 : operation.type === 'removeFromHistory' ? 600 : 150,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The plan prop only matters when the dialog opens. Later ones arrive through the effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, operation, initial, startsAt]);

  useEffect(() => {
    if (planning.status === 'planned') setStacked(planning.plan.stacked ?? []);
  }, [planning]);

  const change = (next: OperationRequest, silent = false) => {
    if (!silent) setEdited(true);
    setOperation(next);
    setPlanning({ status: 'planning' });
  };

  const shown = planning.status === 'planned' ? planning.plan : null;
  const danger = shown?.risk === 'danger';
  const fields =
    initial.type === 'removeFromHistory' && operation.type === 'removeFromHistory' ? (
      <>
        {initial.path === '' && (
          <>
            <TextField label="File or folder" value={operation.path} onChange={(path) => change({ ...operation, path })} />
            <p className="hint">From the top of the project, such as config/secret.env. It doesn’t have to be there anymore.</p>
          </>
        )}
        <Checkbox label="Ignore it from now on" checked={operation.ignore} onChange={(ignore) => change({ ...operation, ignore })} />
      </>
    ) : operation.type === 'rebase' ? (
      <RebaseEditor operation={operation} commits={lists.commits ?? []} end={lists.end} onChange={change} />
    ) : form ? (
      renderFields(
        operation,
        expert,
        lists,
        change,
        operation.type === 'createBranch' && (
          <StartFrom
            value={operation.startPoint}
            opened={initial.type === 'createBranch' ? initial.startPoint : undefined}
            repo={repo}
            onChange={(startPoint) => {
              const { name, checkout } = operation;
              // Without a name there’s nothing to complain about yet.
              change({ type: 'createBranch', name, checkout, ...(startPoint ? { startPoint } : {}) }, name === '');
            }}
          />
        ),
      )
    ) : null;
  // A form with only a checkbox has nothing to type, so Enter can confirm it.
  const onlyCheckbox = ['applyStash', 'getFullHistory', 'spreadChanges'].includes(operation.type) || (initial.type === 'removeFromHistory' && initial.path !== '');
  const takesFocus = fields !== null && !onlyCheckbox;
  // Don't complain about an empty name before anything was typed.
  const showProblem = planning.status === 'refused' && !needsChoice(operation) && (edited || !startsEmpty(initial));

  return (
    <dialog
      ref={dialog}
      className={`operation-dialog risk-${shown?.risk ?? 'safe'}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (shown && !busy) onConfirm(operation, shown);
        }}
        onKeyDown={(event) => {
          // Enter in a text field sends the form, and that’s too easy for something risky.
          if (danger && event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
        }}
      >
        <h1 id={titleId}>
          <span className="title-icon">
            <Icon name={operation.type === 'push' && danger ? 'force-push' : operation.type === 'merge' && operation.strategy === 'rebase' ? 'on-top' : ICONS[operation.type]} />
          </span>
          {shown?.title ?? (operation.type === 'pickFiles' ? `${operation.reverse ? 'Revert' : 'Copy'} some files of a commit` : TITLES[operation.type]) ?? 'Review'}
        </h1>
        <div className="dialog-body">
          {/* Announced, because it appears under the hands of somebody who just agreed to something else. */}
          <div role="alert">
            {outdated && <Message tone="warning">The repository changed, so your files stayed as they were. Check the updated plan.</Message>}
          </div>
          {fields}
          {canTakeAlong(operation) && stacked.length > 0 && (
            <TakeAlong names={stacked} checked={operation.along ?? false} onChange={(along) => change({ ...operation, along })} />
          )}
          <div aria-live="polite">
            {showProblem && planning.status === 'refused' && (
              <Message tone={operation.type === 'addToCommit' || operation.type === 'spreadChanges' || (!edited && operation.type === 'rebase') ? 'info' : 'error'}>
                {planning.problem} {planning.suggestion}
              </Message>
            )}
          </div>
          {shown && <Plan plan={shown} />}
        </div>
        <div className="dialog-actions">
          {/* In a risky dialog, pressing Enter by reflex should do nothing harmful. */}
          <button
            type="button"
            className="secondary"
            onClick={onCancel}
            disabled={busy}
            data-initial-focus={(danger && !takesFocus) || undefined}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={danger ? 'danger' : 'primary'}
            disabled={!shown || busy}
            data-initial-focus={(shown !== null && !danger && !takesFocus) || undefined}
          >
            {busy ? 'Working…' : (shown?.confirmLabel ?? 'Continue')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

type Rewriting = Extract<OperationRequest, { along?: boolean }>;

const REWRITING: readonly OperationRequest['type'][] = ['merge', 'rebase', 'changeAuthor', 'addToCommit', 'spreadChanges', 'splitCommit', 'pull'];

function canTakeAlong(operation: OperationRequest): operation is Rewriting {
  return REWRITING.includes(operation.type);
}

/** For branches that are built on commits which get new versions. */
function TakeAlong({ names, checked, onChange }: { names: string[]; checked: boolean; onChange: (along: boolean) => void }) {
  const id = useId();
  const listed = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return (
    <div>
      <label className="checkbox">
        <input type="checkbox" checked={checked} aria-describedby={id} onChange={(event) => onChange(event.target.checked)} />
        Take other branches along: {listed.join(', ')}
      </label>
      <p id={id} className="hint">
        {names.length === 1 ? 'It’s' : 'They’re'} built on these commits, and can move to the new versions.
      </p>
    </div>
  );
}

/** Whether the next step is obviously to tick something. */
function needsChoice(operation: OperationRequest): boolean {
  if (operation.type === 'deleteBranches') return operation.branches.length === 0;
  if (operation.type === 'copyCommits') return operation.commits.length === 0;
  if (operation.type === 'revertCommits') return operation.commits.length === 0;
  return (operation.type === 'stash' || operation.type === 'splitCommit' || operation.type === 'pickFiles') && operation.paths?.length === 0;
}

function startsEmpty(operation: OperationRequest): boolean {
  switch (operation.type) {
    case 'createBranch':
    case 'renameBranch':
    case 'moveCommits':
    case 'branchFromStash':
    case 'renameTag':
    case 'bisectStart':
    case 'addSubmodule':
    case 'trackLargeFiles':
    case 'addHook':
    case 'createTag':
    case 'editRemote':
    case 'setUpstream':
    case 'changeAuthor':
    case 'renameFile':
    case 'bisectRun':
    case 'getPullRequest':
      return true;
    case 'removeFromHistory':
      return operation.path === '';
    case 'addRemote':
      return operation.url === '';
    case 'addWorktree':
      return operation.create;
    default:
      return false;
  }
}

function Message({ tone, children }: { tone: 'info' | 'warning' | 'error'; children: ReactNode }) {
  return (
    <p className={`message message-${tone}`}>
      <Icon name={`code:${tone}`} />
      <span>{children}</span>
    </p>
  );
}

function PlanFiles({ heading, paths }: { heading: string; paths: string[] }) {
  const [shown, more] = useLongList(paths);
  return (
    <ul className="plan-list" tabIndex={0} aria-label={heading}>
      {shown.map((path) => (
        <li key={path}>{path}</li>
      ))}
      {more}
    </ul>
  );
}

function Plan({ plan }: { plan: OperationPlan }) {
  return (
    <>
      <p>{plan.summary}</p>
      {plan.warnings.map((warning, index) => (
        <Message key={`${index}-${warning}`} tone="warning">
          {warning}
        </Message>
      ))}
      {plan.files && (
        <section>
          <h2>{plan.files.heading}</h2>
          <PlanFiles {...plan.files} />
        </section>
      )}
      {plan.groups && (
        <section aria-label={plan.groups.heading}>
          <h2>{plan.groups.heading}</h2>
          {plan.groups.items.map(({ title, detail, lines }, index) => (
            <details key={index} open={plan.groups!.items.length < 4}>
              <summary>
                {title} <span className="hint">{detail}</span>
              </summary>
              <pre className="plan-todo plan-patch" tabIndex={0} role="region" aria-label={`Changes for ${title}`}>
                {lines.map((line, at) => (
                  <span key={at} className={line.startsWith('+') ? 'diff-added' : line.startsWith('-') ? 'diff-deleted' : undefined}>
                    {line}
                  </span>
                ))}
              </pre>
            </details>
          ))}
        </section>
      )}
      {plan.commits && plan.commits.total > 0 && (
        <section>
          <h2>{plan.commits.heading}</h2>
          <ul className="plan-list" tabIndex={0} aria-label={plan.commits.heading}>
            {plan.commits.items.map((commit) => (
              <li key={commit.oid} className="plan-commit">
                <Icon name="commit" />
                <span>
                  {commit.subject || '(no message)'}{' '}
                  <span className="hint">
                    {commit.author}, {timeAgo(commit.date)}
                  </span>
                </span>
              </li>
            ))}
            {plan.commits.total > plan.commits.items.length && (
              <li className="hint">and {plan.commits.total - plan.commits.items.length} more</li>
            )}
          </ul>
        </section>
      )}
      {plan.steps.length > 0 && (
        <section>
          <h2>{plan.steps.length === 1 ? 'Git command' : 'Git commands'}</h2>
          {/* Somebody who copies a command gets the real characters, not the marks. */}
          <ol
            className="plan-steps"
            onCopy={(event) => {
              const selected = window.getSelection()?.toString() ?? '';
              const copied = asCopied(selected, plan.steps.map((step) => step.command).join('\n'));
              if (copied === selected) return;
              event.clipboardData.setData('text/plain', copied);
              event.preventDefault();
            }}
          >
            {plan.steps.map((step, index) => (
              <li key={`${index}-${step.command}`}>
                <code tabIndex={0}>{step.command}</code>
                <p className="hint">{step.explanation}</p>
              </li>
            ))}
          </ol>
        </section>
      )}
      {plan.patch && (
        <section>
          <h2>{plan.patchHeading ?? 'Lines'}</h2>
          <pre className="plan-todo plan-patch" tabIndex={0} role="region" aria-label="Lines in the patch">
            {patchLines(plan.patch).map((line, index) => (
              <span key={index} className={line.startsWith('+') ? 'diff-added' : line.startsWith('-') ? 'diff-deleted' : undefined}>
                {line}
              </span>
            ))}
          </pre>
        </section>
      )}
      {plan.content && (
        <section>
          <h2>What the file will contain</h2>
          <pre className="plan-todo" tabIndex={0} role="region" aria-label="What the file will contain">{plan.content}</pre>
        </section>
      )}
      {plan.todo && (
        <section>
          <h2>Instructions for Git, oldest commit first</h2>
          <pre className="plan-todo" tabIndex={0} role="region" aria-label="Instructions for Git">{plan.todo.join('\n')}</pre>
        </section>
      )}
      <p className={plan.undo.available ? 'undo-note available' : 'undo-note'}>
        <Icon name={plan.undo.available ? 'undo' : 'code:info'} />
        <span>{plan.undo.note}</span>
      </p>
    </>
  );
}

const KEEP: readonly (readonly [KeepChanges, string])[] = [
  ['uncommitted', 'My uncommitted changes (keep)'],
  ['unstaged', 'All my files as they are (mixed)'],
  ['staged', 'All my files as they are, staged (soft)'],
];

/** The others don’t bring both sides together. */
const canPrefer = (strategy: MergeStrategy) => strategy !== 'rebase' && strategy !== 'ff-only';

function renderFields(
  operation: OperationRequest,
  expert: boolean,
  { files = [], commits = [], more = 0, upstreams = [], remotes = [], branches = [] }: FormLists,
  change: (operation: OperationRequest, silent?: boolean) => void,
  startFrom: ReactNode,
): ReactNode {
  switch (operation.type) {
    case 'createBranch':
      return (
        <>
          <TextField label="Branch name" value={operation.name} onChange={(name) => change({ ...operation, name })} />
          {startFrom}
          <Checkbox
            label="Switch to the new branch"
            checked={operation.checkout}
            onChange={(checkout) => change({ ...operation, checkout })}
          />
        </>
      );
    case 'renameBranch':
      return (
        <TextField
          label={`New name for ${operation.from}`}
          value={operation.to}
          onChange={(to) => change({ ...operation, to })}
        />
      );
    case 'deleteBranches':
      return <CleanUpForm operation={operation} onChange={change} />;
    case 'setUpstream':
      return (
        <Choice
          label={`Remote branch for ${operation.branch}`}
          value={operation.upstream ?? ''}
          onChange={(upstream) => change({ ...operation, upstream: upstream || null })}
          options={[['', 'None'], ...upstreams.map((name) => [name, name] as const)]}
        />
      );
    case 'copyCommits':
      return <CopyForm operation={operation} commits={commits} more={more} onChange={change} />;
    case 'pickFiles':
      return (
        <>
          <FileChoice
            label={operation.reverse ? 'Files to revert' : 'Files to copy'}
            files={files}
            chosen={operation.paths}
            onToggle={(path, yes) => change({ ...operation, paths: withFile(files, operation.paths, path, yes) })}
          />
          <Choice
            label="What to do with the changes"
            value={operation.as}
            onChange={(as) => change({ ...operation, as })}
            options={[
              ['commit', 'Add them as a new commit'],
              ['changes', 'Only change the files, and commit later'],
            ]}
          />
          {operation.as === 'commit' && (
            <TextArea label="Message" value={operation.message} onChange={(message) => change({ ...operation, message })} />
          )}
        </>
      );
    case 'revertCommits':
      return <RevertForm operation={operation} commits={commits} onChange={change} />;
    case 'changeAuthor':
      return (
        <AuthorForm
          operation={operation}
          commits={commits}
          onChange={change}
          field={(label, value, onChange) => <TextField key={label} label={label} value={value} onChange={onChange} />}
        />
      );
    case 'bisectStart':
      return (
        <>
          <TextField
            label="A version that still worked"
            value={operation.good}
            onChange={(good) => change({ ...operation, good })}
          />
          <p className="hint">A tag, a branch or a commit ID. You can also start from a commit in the graph.</p>
        </>
      );
    case 'bisectRun':
      return (
        <>
          <TextField label="Command" value={operation.command} onChange={(command) => change({ ...operation, command })} />
          <p className="hint">
            It has to fail when the problem is there, such as npm test. If each version needs its own packages, install them first: npm ci
            &amp;&amp; npm test.
          </p>
        </>
      );
    case 'renameFile':
      return (
        <>
          <TextField label={`New name for ${operation.path}`} value={operation.to} onChange={(to) => change({ ...operation, to })} />
          <p className="hint">Change the folders in front of it to move it.</p>
        </>
      );
    case 'getPullRequest':
      return (
        <>
          <TextField label="Number or link" value={operation.which} onChange={(which) => change({ ...operation, which })} />
          <p className="hint">Such as 12, or the address of its page. For merge requests on GitLab too.</p>
          {remotes.length > 1 && (
            <Choice
              label="Where it is"
              value={operation.remote ?? ''}
              onChange={(remote) => change({ type: 'getPullRequest', which: operation.which, ...(remote ? { remote } : {}) })}
              options={[['', 'Let GitPlex choose'], ...remotes.map((name) => [name, name] as const)]}
            />
          )}
        </>
      );
    case 'spreadChanges':
      return <Checkbox label="Also change commits that are on a remote" checked={operation.pushed} onChange={(pushed) => change({ ...operation, pushed })} />;
    case 'updateFork':
      return (
        <>
          {remotes.length > 2 && (
            <Choice label="Original project" value={operation.from} onChange={(from) => change({ ...operation, from })} options={remotes.map((name) => [name, name] as const)} />
          )}
          {branches.length > 1 && (
            <Choice label="Branch to update" value={operation.branch} onChange={(branch) => change({ ...operation, branch })} options={branches.map((name) => [name, name] as const)} />
          )}
          <Checkbox label="Send it to your fork too" checked={operation.push} onChange={(push) => change({ ...operation, push })} />
        </>
      );
    case 'addWorktree':
      return (
        <>
          {operation.create && (
            <TextField label="Name for the new branch" value={operation.branch} onChange={(branch) => change({ ...operation, branch })} />
          )}
          <TextField
            label="Folder name (optional)"
            value={operation.folder}
            onChange={(folder) => change({ ...operation, folder })}
          />
        </>
      );
    case 'addSubmodule':
      return (
        <>
          <TextField label="Address of the repository" value={operation.url} onChange={(url) => change({ ...operation, url })} />
          <TextField label="Folder (optional)" value={operation.folder} onChange={(folder) => change({ ...operation, folder })} />
        </>
      );
    case 'trackLargeFiles':
      return (
        <>
          <TextField label="Which files" value={operation.pattern} onChange={(pattern) => change({ ...operation, pattern })} />
          <p className="hint">For example *.psd for all Photoshop files, or videos/** for everything in a folder.</p>
        </>
      );
    case 'addHook':
      return (
        <>
          <TextField label="Command" value={operation.command} onChange={(command) => change({ ...operation, command })} />
          <p className="hint">For example “npm test”. It runs at the top of the project.</p>
          <Choice
            label="When to run it"
            value={operation.name}
            onChange={(name) => change({ ...operation, name })}
            options={[
              ['pre-commit', 'Before each commit'],
              ['pre-push', 'Before each push'],
            ]}
          />
        </>
      );
    case 'moveBranch':
      return (
        <Choice
          label="What to keep"
          value={operation.keep}
          onChange={(keep) => change({ ...operation, keep })}
          options={[
            ...KEEP,
            // Throwing away uncommitted work isn't a choice to come across by accident.
            ...(expert || operation.keep === 'nothing' ? ([['nothing', 'Nothing, not even uncommitted changes (hard)']] as const) : []),
          ]}
        />
      );
    case 'createTag':
      return (
        <>
          <TextField label="Tag name" value={operation.name} onChange={(name) => change({ ...operation, name })} />
          <p className="hint">Often a version, such as v1.2.0.</p>
          <TextArea
            label="Message (optional)"
            value={operation.message}
            rows={Math.min(10, operation.message.split('\n').length + 1)}
            onChange={(message) => change({ ...operation, message })}
          />
          <NotesForTag commit={operation.commit} onNotes={(text) => change({ ...operation, message: [operation.message.trim(), text].filter(Boolean).join('\n\n') })} />
        </>
      );
    case 'renameTag':
      return (
        <>
          <TextField label="New name" value={operation.to} onChange={(to) => change({ ...operation, to })} />
          {operation.onRemote !== undefined && (
            <Checkbox
              label="Rename it on the remote too"
              checked={operation.onRemote}
              onChange={(onRemote) => change({ ...operation, onRemote })}
            />
          )}
        </>
      );
    case 'deleteTag':
      return (
        <Checkbox
          label="Delete it on the remote too"
          checked={operation.onRemote ?? false}
          onChange={(onRemote) => change({ ...operation, onRemote })}
        />
      );
    case 'addRemote':
      return (
        <>
          <TextField label="Address" value={operation.url} onChange={(url) => change({ ...operation, url })} />
          <p className="hint">
            Create an empty repository on GitHub, GitLab or another server first, and copy its address from there.
          </p>
          <TextField label="Name" value={operation.name} onChange={(name) => change({ ...operation, name })} />
        </>
      );
    case 'editRemote':
      return (
        <>
          <TextField label="Address" value={operation.url} onChange={(url) => change({ ...operation, url })} />
          <TextField label="Name" value={operation.name} onChange={(name) => change({ ...operation, name })} />
        </>
      );
    case 'splitCommit':
      return (
        <>
          <SplitForm operation={operation} files={files} onChange={change} />
          <TextArea label="Message for the first commit" value={operation.first} onChange={(first) => change({ ...operation, first })} />
          <TextArea
            label="Message for the second commit, with the rest"
            value={operation.second}
            onChange={(second) => change({ ...operation, second })}
          />
        </>
      );
    case 'combineCommits':
    case 'goBack':
      return (
        <TextArea
          label="Message"
          value={operation.message}
          rows={operation.type === 'combineCommits' ? 6 : 4}
          onChange={(message) => change({ ...operation, message })}
        />
      );
    case 'addToCommit':
      return <CommitChoice kind="add" commit={operation.commit} onChange={(commit, silent) => change({ ...operation, commit }, silent)} />;
    case 'moveCommits':
      return (
        <>
          <TextField label="Name for the new branch" value={operation.name} onChange={(name) => change({ ...operation, name })} />
          <CommitChoice kind="move" commit={operation.commit} onChange={(commit, silent) => change({ ...operation, commit }, silent)} />
        </>
      );
    case 'applyPatch':
      return (
        <Choice
          label="How to add it"
          value={operation.as}
          onChange={(as) => change({ ...operation, as })}
          options={[
            ['commits', 'As commits'],
            ['changes', 'As changes to commit myself'],
          ]}
        />
      );
    case 'ignore':
      return (
        <>
          <Choice
            label="What to ignore"
            value={operation.pattern}
            onChange={(pattern) => change({ ...operation, pattern })}
            options={ignoreChoices(operation.path).map(({ pattern, label }) => [pattern, label] as const)}
          />
          {expert && (
            <Choice
              label="For whom"
              value={operation.shared ? 'everyone' : 'me'}
              onChange={(who) => change({ ...operation, shared: who === 'everyone' })}
              options={[
                ['everyone', 'Everyone on this project (.gitignore)'],
                ['me', 'Only this computer'],
              ]}
            />
          )}
        </>
      );
    case 'stash':
      return (
        <>
          <TextField
            label="Name (optional)"
            value={operation.message}
            onChange={(message) => change({ ...operation, message })}
          />
          <Choice
            label="What to put aside"
            value={operation.paths ? 'chosen' : operation.untracked ? 'everything' : 'tracked'}
            onChange={(what) =>
              change({
                type: 'stash',
                message: operation.message,
                untracked: what !== 'tracked',
                ...(what === 'chosen' ? { paths: [] } : {}),
              })
            }
            options={[
              ['everything', 'All changes'],
              ['tracked', 'All changes, but not new files'],
              ...(files.length > 1 ? ([['chosen', 'Only files I choose']] as const) : []),
            ]}
          />
          {operation.paths && (
            <FileChoice
              label="Files to put aside"
              files={files}
              chosen={operation.paths}
              onToggle={(path, yes) => change({ ...operation, paths: withFile(files, operation.paths!, path, yes) })}
            />
          )}
        </>
      );
    case 'applyStash':
      return (
        <Checkbox
          label="Keep the stash too"
          checked={operation.keep}
          onChange={(keep) => change({ ...operation, keep })}
        />
      );
    case 'branchFromStash':
      return <TextField label="Name for the new branch" value={operation.name} onChange={(name) => change({ ...operation, name })} />;
    case 'getFullHistory':
      return (
        <Checkbox
          label="Get the other branches too"
          checked={operation.branches}
          onChange={(branches) => change({ ...operation, branches })}
        />
      );
    case 'merge':
      return (
        <>
          <Choice
            label="How to combine"
            value={operation.strategy}
            onChange={(strategy) => {
              const { prefer, ...rest } = operation;
              change({ ...rest, strategy, ...(prefer && canPrefer(strategy) ? { prefer } : {}) });
            }}
            options={[
              ['auto', 'Let Git decide'],
              ['no-ff', 'Always create a merge commit'],
              ['squash', 'Combine everything into one change (squash)'],
              ['rebase', 'Put my commits on top instead (rebase)'],
              ...(expert ? ([['ff-only', 'Fast-forward only']] as const) : []),
            ]}
          />
          {expert && canPrefer(operation.strategy) && (
            <Choice
              label="If both changed the same lines"
              value={operation.prefer ?? 'ask'}
              onChange={(choice) => {
                const { type, source, strategy } = operation;
                change({ type, source, strategy, ...(choice === 'ask' ? {} : { prefer: choice }) });
              }}
              options={[
                ['ask', 'Ask me about each place'],
                ['ours', 'Always keep my version (ours)'],
                ['theirs', `Always take the version from ${operation.source} (theirs)`],
              ]}
            />
          )}
        </>
      );
    case 'pull':
      return (
        <Choice
          label="How to combine"
          value={operation.strategy}
          onChange={(strategy) => change({ ...operation, strategy })}
          options={[
            ['merge', 'Merge the new commits into mine'],
            ['rebase', 'Put my commits on top (rebase)'],
            ['ff-only', 'Only if I have no commits of my own (fast-forward)'],
          ]}
        />
      );
    default:
      return null;
  }
}

function TextField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-initial-focus
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}

function TextArea({ label, value, rows = 2, onChange }: { label: string; value: string; rows?: number; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={rows} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

/** Fills in what changed since the last version. */
function NotesForTag({ commit, onNotes }: { commit: string; onNotes: (text: string) => void }) {
  const client = useClient();
  const [note, setNote] = useState<string | null>(null);
  const fill = async () => {
    setNote('Collecting the changes…');
    try {
      const notes = await client.request('getReleaseNotes', { left: null, right: commit });
      if (notes.since === null) return setNote('There’s no earlier version to compare it with.');
      const since = versionName(notes.since);
      if (notes.groups.length === 0) return setNote(`Nothing is new since ${since}.`);
      onNotes(notesText(notes, { markdown: false, names: false }));
      setNote(`Added what changed since ${since}.`);
    } catch (error) {
      setNote((error as Error).message);
    }
  };
  return (
    <>
      <button type="button" className="link" onClick={() => void fill()}>
        <Icon name="code:list-unordered" />
        Add what’s new since the last version
      </button>
      <p className="hint" role="status">
        {note}
      </p>
    </>
  );
}

function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value as T)} data-initial-focus>
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}
