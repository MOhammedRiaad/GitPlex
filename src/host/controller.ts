import { join, relative } from 'node:path';
import { GitError } from '../core/git/errors';
import { readFinishedBranches } from '../core/git/finishedBranches';
import { archiveName, saveArchive } from '../core/git/archive';
import { backupName, openBackup, saveBackup } from '../core/git/backup';
import { testConnection } from '../core/git/connection';
import { readDeletedFiles } from '../core/git/deletedFiles';
import { readPeople } from '../core/git/people';
import { hookFile } from '../core/git/hooks';
import { Repository } from '../core/git/repository';
import { isPathInside, realPlace } from '../core/git/safePath';
import { isRunnable } from '../core/git/renaming';
import type { GitRunner } from '../core/git/runner';
import { readComparison } from '../core/git/compare';
import { notedCommits, readNote } from '../core/git/notes';
import { previousVersion, readReleaseNotes } from '../core/git/releaseNotes';
import { readRewrite } from '../core/git/rewrite';
import { readActivity } from '../core/git/activity';
import { searchFiles } from '../core/git/searchFiles';
import { readTemplate } from '../core/git/template';
import { committedFile, websiteInfo, websiteLink, WebsiteError } from '../core/git/website';
import { readWhereabouts } from '../core/git/whereabouts';
import { readOlderCommits } from '../core/git/olderCommits';
import { readEditableCommits } from '../core/git/editableCommits';
import { identityFrom, readSettings } from '../core/git/settings';
import { readSubmodules } from '../core/git/submodules';
import { listWorktrees } from '../core/git/worktrees';
import { OperationService, type PreviewSetting } from '../core/operations/service';
import type { BlameTarget, CompareTarget, ConflictTarget, GraphTarget, HostMessage, LinesTarget, MethodName, Params, Result, SearchTarget, ViewState } from '../shared/protocol';
import { isCopy, type MenuAction } from '../shared/menu';
import type { Mode, OperationRequest, OperationResult, PatchSource, WebTarget } from '../shared/types';
import { changeCount, type ChangeCount } from '../shared/changeCount';
import { ignoreChoices } from '../shared/ignoreChoices';
import { MENU_HINTS, parseMenuArgument, sectionOf } from './menu';
import { parseWebviewMessage } from './validate';

export interface HostSettings {
  mode: Mode;
  preview: PreviewSetting;
  maxFileSize: number;
  /** Whether to count the changed files for the icon. Counted unless false. */
  countChanges?: boolean;
  /** What runs on servers whose name doesn’t tell, by host name. */
  websites?: Readonly<Record<string, string>>;
}

/** What the controller needs from the editor. Lets it run without VS Code in tests. */
export interface Editor {
  settings(): HostSettings;
  setMode(mode: Mode): Promise<void>;
  /** Folders open in the window. */
  folders(): string[];
  openDiff(repository: Repository, params: Params<'openDiff'>): Promise<void>;
  openGraph(): Promise<void>;
  /** Opens a page in the browser. */
  openWebsite(url: string): Promise<void>;
  /** `done` says what was copied. Without it, that’s a link. */
  copyText(text: string, done?: string): Promise<void>;
  /** Says why there’s no website, with a button for the setting that would help. */
  offerSettings(message: string, setting: string): void;
  /** Opens the tab for submodules, folders, large files, checks and signing. */
  openSetup(): Promise<void>;
  /** Shows a tab to choose single lines of a file in. */
  openLines(target: LinesTarget): Promise<void>;
  /** Shows a tab with who changed each line of a file. */
  openBlame(target: BlameTarget): Promise<void>;
  /** Shows a tab to settle the conflicts of a file in. */
  openConflict(target: ConflictTarget): Promise<void>;
  /** Shows a tab with the differences between two branches, tags or commits. */
  openCompare(target: CompareTarget): Promise<void>;
  /** Shows a tab to search the files of a version in. */
  openSearch(target: SearchTarget): Promise<void>;
  /** Opens the tab that says what happened in the project. */
  openActivity(): Promise<void>;
  /** Opens a file as it was in a commit, to read. */
  openVersion(repository: Repository, commit: string, path: string, line: number): Promise<void>;
  /** Asks where to save a file, and saves it there. */
  saveFile(name: string, content: Buffer, root?: string): Promise<void>;
  /** Asks where to save a zip file. */
  pickArchive(name: string, root: string): Promise<string | undefined>;
  /** Says that something is done, with a way to see the file. */
  showSaved(path: string, note?: string): void;
  /** Asks where to save a backup. */
  pickBackupTarget(name: string, root: string): Promise<string | undefined>;
  /** Lets the user pick a backup, and the folder to create the project in. */
  pickBackup(): Promise<{ file: string; parent: string } | undefined>;
  /** Lets the user pick a patch on this computer. */
  pickPatch(): Promise<string | undefined>;
  /** Opens a file to edit. */
  openFile(path: string): Promise<void>;
  /** Opens a folder in a new window. */
  openFolder(path: string): Promise<void>;
  pickRepository(repositories: Repository[]): Promise<Repository | undefined>;
  initRepository(): Promise<void>;
  cloneRepository(): Promise<void>;
  showLog(): void;
  /** Shows progress for actions that can take long, and lets people cancel them. */
  withProgress<T>(title: string, task: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

export type Post = (message: HostMessage) => void;

interface Session {
  repository: Repository;
  service: OperationService;
}

/** Actions that use the network, or work through the whole history. */
const SLOW_ACTIONS: Partial<Record<OperationRequest['type'], string>> = {
  fetch: 'Fetching…',
  getFullHistory: 'Getting the full history…',
  pull: 'Pulling…',
  push: 'Pushing…',
  updateBranch: 'Updating the branch…',
  updateFork: 'Updating the fork…',
  updateSubmodules: 'Downloading repositories…',
  addSubmodule: 'Downloading the repository…',
  downloadLargeFiles: 'Downloading large files…',
  pushTag: 'Pushing the tag…',
  pushAllTags: 'Pushing your tags…',
  pushNotes: 'Sending notes…',
  getNotes: 'Getting notes…',
  deleteRemoteBranch: 'Deleting the branch on the remote…',
  optimize: 'Tidying up the history…',
  removeFromHistory: 'Building the history again…',
  bisectRun: 'Running your command on each version…',
  fixLineEndings: 'Fixing line endings…',
  spreadChanges: 'Building the commits again…',
  getPullRequest: 'Getting the pull request…',
};

function progressTitle(operation: OperationRequest): string | undefined {
  if (operation.type === 'deleteTag' && operation.onRemote) return 'Deleting the tag…';
  if (operation.type === 'renameTag') return operation.onRemote ? 'Renaming the tag…' : undefined;
  return SLOW_ACTIONS[operation.type];
}

/** More than anyone reads through. The interface asks for a more exact search instead. */
const MAX_FOUND = 200;

interface View {
  /** Shows actions started elsewhere, such as from the command palette. */
  primary: boolean;
  /** Shows commits that were asked for elsewhere. */
  graph?: boolean;
  /** When set, scopes this view’s requests to a specific repository root in multi-root workspaces. */
  root?: string;
}

/** Holds the open repository and answers every view. */
export class Controller {
  private sessions: Session[] = [];
  private active: Session | null = null;
  private view: ViewState = { status: 'loading' };
  private readonly views = new Map<Post, View & { ready: boolean }>();
  private pending: OperationRequest | null = null;
  private pendingTarget: GraphTarget | null = null;
  private pendingFind = false;
  private readonly searches = new Map<string, AbortController>();
  private discovering: Promise<void> | null = null;
  private discoverAgain = false;
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  private dirty = false;
  private executing = 0;
  private counting: Promise<void> | null = null;
  private countAgain = false;
  /** How often the state was published, to tell whether a count is older than it. */
  private published = 0;
  private readonly countListeners = new Set<(count: ChangeCount | null) => void>();
  private readonly repositoryListeners = new Set<(repository: Repository | null) => void>();

  constructor(
    private readonly runner: GitRunner,
    private readonly editor: Editor,
  ) {}

  get repository(): Repository | null {
    return this.active?.repository ?? null;
  }

  /** True while an operation is actively mutating the repository (suppresses watcher refresh storms). */
  get isExecuting(): boolean {
    return this.executing > 0;
  }

  /** True when at least one UI view is connected and listening. */
  get hasViews(): boolean {
    return this.views.size > 0;
  }

  repositoryAt(root: string): Repository | null {
    return this.sessions.find((session) => session.repository.root === root)?.repository ?? null;
  }

  onRepositoryChange(listener: (repository: Repository | null) => void): void {
    this.repositoryListeners.add(listener);
  }

  /** Tells how many files have changes, also while no view is open. */
  onCount(listener: (count: ChangeCount | null) => void): void {
    this.countListeners.add(listener);
  }

  /** For when counting was turned on or off, which should show at once. */
  updateCount(): Promise<void> {
    if (this.views.size === 0 || !this.countsChanges()) return this.countInBackground();
    this.emitCount(countState(this.view));
    return Promise.resolve();
  }

  /** Connects a view. Returns a function that disconnects it. */
  connect(post: Post, options: View): () => void {
    this.views.set(post, { ...options, ready: false });
    if (this.dirty) {
      this.dirty = false;
      void this.refresh();
    }
    return () => {
      const removed = this.views.get(post);
      this.views.delete(post);
      if (removed?.graph) this.searches.get('history')?.abort();
    };
  }

  dispose(): void {
    this.stopSearching();
    this.views.clear();
    this.repositoryListeners.clear();
    this.countListeners.clear();
  }

  /** Looks for repositories in the open folders and keeps the current one if it’s still there. */
  discover(): Promise<void> {
    if (this.discovering) {
      this.discoverAgain = true;
      return this.discovering;
    }
    this.discovering = (async () => {
      do {
        this.discoverAgain = false;
        const found = new Map<string, Session>();
        let failure: GitError | null = null;
        const results = await Promise.allSettled(
          this.editor.folders().map((folder) => Repository.open(this.runner, folder)),
        );
        for (const outcome of results) {
          if (outcome.status === 'fulfilled') {
            const repository = outcome.value;
            const known = this.sessions.find((session) => session.repository.root === repository.root);
            found.set(repository.root, known ?? this.createSession(repository));
          } else {
            const error: unknown = outcome.reason;
            if (!(error instanceof GitError)) throw error;
            if (error.kind !== 'not-a-repository') failure = error;
          }
        }
        this.sessions = [...found.values()];
        const current = this.sessions.find((session) => session === this.active);
        this.activate(current ?? this.sessions[0] ?? null);
        if (!this.active && failure) {
          this.publish({ status: 'error', message: failure.message, suggestion: failure.suggestion });
          continue;
        }
        const read = this.refresh();
        // Without a view it’s only the count, which starting up shouldn’t wait for.
        if (this.views.size > 0) await read;
      } while (this.discoverAgain);
    })().finally(() => (this.discovering = null));
    return this.discovering;
  }

  /**
   * Reads the repository again and updates every view. Without one, only counts the changed files.
   * Calls that overlap share one read.
   */
  refresh(): Promise<void> {
    if (this.views.size === 0) {
      this.dirty = true;
      return this.countInBackground();
    }
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        const target = this.active;
        const next = await this.readState();
        // Discard stale reads if the active repository changed mid-read.
        if (this.active !== target) {
          this.refreshAgain = true;
          continue;
        }
        this.publish(next);
      } while (this.refreshAgain);
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private countInBackground(): Promise<void> {
    if (this.countListeners.size === 0) return Promise.resolve();
    if (!this.countsChanges()) {
      this.emitCount(null);
      return Promise.resolve();
    }
    if (this.counting) {
      this.countAgain = true;
      return this.counting;
    }
    this.counting = (async () => {
      do {
        this.countAgain = false;
        const { active, published } = this;
        const count = await this.readCount();
        if (this.active !== active || this.published !== published) {
          // A view that connected meanwhile brings its own count.
          if (this.views.size > 0) return;
          this.countAgain = true;
          continue;
        }
        this.emitCount(count);
      } while (this.countAgain);
    })().finally(() => (this.counting = null));
    return this.counting;
  }

  /** One Git command, which takes no lock, so it never gets in the way of others. */
  private async readCount(): Promise<ChangeCount | null> {
    const repository = this.active?.repository;
    if (!repository) return null;
    try {
      return changeCount(await repository.status(), this.sessions.length > 1 ? repository.name : undefined);
    } catch {
      // Nobody asked, so there’s no message. The log has the command that failed.
      return null;
    }
  }

  private countsChanges(): boolean {
    return this.editor.settings().countChanges !== false;
  }

  private emitCount(count: ChangeCount | null): void {
    // Asked here, because counting can be turned off while Git runs.
    const shown = this.countListeners.size > 0 && this.countsChanges() ? count : null;
    for (const listener of this.countListeners) listener(shown);
  }

  async selectRepository(): Promise<void> {
    const choice = await this.editor.pickRepository(this.sessions.map((session) => session.repository));
    const session = this.sessions.find((candidate) => candidate.repository === choice);
    if (!session) return;
    this.activate(session);
    await this.refresh();
  }

  /** Shows an action in the primary view, as soon as that view has loaded. */
  requestOperation(operation: OperationRequest): void {
    this.pending = operation;
    this.deliverPending();
  }

  /** Opens the list of actions in the primary view, as soon as that view has loaded. */
  requestFind(): void {
    this.pendingFind = true;
    this.deliverPending();
  }

  /** A command of the menu that a right click opens, with whatever it was given. */
  async runMenu(action: MenuAction, argument: unknown): Promise<void> {
    const click = parseMenuArgument(action, argument);
    if (!click) throw new Error(MENU_HINTS[sectionOf(action)]);
    // The type of the view is enough to find it, because there’s one graph and one sidebar.
    const role = click.view === 'gitplex.graph' ? 'graph' : 'primary';
    const post = [...this.views].find(([, view]) => view[role] && view.ready)?.[0];
    if (!post) return;
    const { repository } = this.sessionFor(post);
    // A branch named main is in most projects, so it mustn’t be taken for the one in another.
    if (click.root !== undefined && click.root !== repository.root) {
      throw new Error('Another repository was opened in the meantime. Right-click again.');
    }
    if (!isCopy(action)) {
      post({ kind: 'menu', action, target: click.target });
      return;
    }
    const { commit, commits, ref } = click.target;
    if (commits) return this.copyIds(commits, repository);
    if (!(await repository.resolve(commit ?? ref!))) {
      throw new Error(commit ? 'That commit isn’t there anymore.' : `That ${sectionOf(action)} isn’t there anymore.`);
    }
    if (action === 'commit.copyId') await this.editor.copyText(commit!, 'Commit ID copied');
    else if (action === 'commit.copyMessage') await this.editor.copyText(await repository.message(commit!), 'Commit message copied');
    else {
      const name = ref!.replace(/^refs\/(?:heads|remotes|tags)\//, '');
      await this.editor.copyText(name, action === 'tag.copyName' ? 'Tag name copied' : 'Branch name copied');
    }
  }

  /** One per line, in the order given. */
  private async copyIds(commits: readonly string[], repository: Repository): Promise<void> {
    // One command for all of them, not one for each.
    const { total } = await repository.commits(['--ignore-missing', '--no-walk=unsorted', ...commits], commits.length);
    if (total < commits.length) throw new Error('One of these commits isn’t there anymore.');
    await this.editor.copyText(commits.join('\n'), 'Commit IDs copied');
  }

  /** Opens the graph, and shows a commit or the history of a file there. */
  async openGraph(target?: GraphTarget): Promise<void> {
    if (target) this.pendingTarget = target;
    await this.editor.openGraph();
    this.deliverPending();
  }

  /** Shows the history of a file on disk, in the repository it belongs to. */
  async showFileHistory(path: string): Promise<void> {
    await this.openGraph({ file: await this.fileInRepository(path) });
  }

  /** Shows who changed each line of a file on disk, in the repository it belongs to. */
  async showBlame(path: string): Promise<void> {
    const file = await this.fileInRepository(path);
    await this.editor.openBlame({ root: this.session().repository.root, path: file });
  }

  /** Compares the current branch with whatever is chosen in the tab. */
  async showCompare(): Promise<void> {
    const { repository } = this.session();
    const { head } = await repository.status();
    if (!head.oid) throw new Error('There’s nothing to compare yet. Make your first commit.');
    const current = head.branch === null ? head.oid : `refs/heads/${head.branch}`;
    await this.editor.openCompare({ root: repository.root, left: current, right: head.upstream && !head.upstreamGone ? `refs/remotes/${head.upstream}` : current });
  }

  /** Searches the files of the current branch, or of whatever is chosen in the tab. */
  async showSearch(): Promise<void> {
    const { repository } = this.session();
    const { head } = await repository.status();
    if (!head.oid) throw new Error('There’s nothing to search yet. Make your first commit.');
    await this.editor.openSearch({ root: repository.root, version: head.branch === null ? head.oid : `refs/heads/${head.branch}` });
  }

  /** Compares a tag with the version before it. */
  private async openWhatsNew(tag: string, { repository }: Session): Promise<void> {
    const commit = await repository.resolve(`refs/tags/${tag}`);
    if (!commit) throw new Error(`The tag “${tag}” doesn’t exist anymore.`);
    const left = await previousVersion(repository, commit);
    if (!left) throw new Error(`${tag} is the first version, so there’s no older one to compare it with.`);
    await this.editor.openCompare({ root: repository.root, left, right: `refs/tags/${tag}`, notes: true });
  }

  /** Plans to ignore a file or folder on disk, in the repository it belongs to. */
  async startIgnoring(path: string, isFolder: boolean): Promise<void> {
    const file = `${await this.fileInRepository(path)}${isFolder ? '/' : ''}`;
    this.requestOperation({ type: 'ignore', path: file, pattern: ignoreChoices(file)[0]?.pattern ?? '', shared: true });
  }

  /** Plans to apply a patch. Without a path, the user picks one. */
  async startPatch(path?: string): Promise<void> {
    const { service } = this.session();
    const file = path ?? (await this.editor.pickPatch());
    if (file) this.requestOperation(await service.patchRequest(file));
  }

  async savePatch(source: PatchSource, session = this.session()): Promise<void> {
    const { name, content } = await session.service.patch(source);
    await this.editor.saveFile(name, content, session.repository.root);
  }

  /** Saves the files of a commit, or of the current one, without the history. */
  async saveArchive(commit?: string, { repository } = this.session()): Promise<void> {
    const oid = commit ?? (await repository.resolve('HEAD'));
    if (!oid) throw new Error('There’s nothing to save yet. Make your first commit.');
    const name = await archiveName(repository, oid);
    const target = await this.editor.pickArchive(`${name}.zip`, repository.root);
    if (!target) return;
    const saved = await this.cancellable('Saving the files…', (signal) => saveArchive(repository, oid, name, target, signal).then(() => true));
    if (saved) this.editor.showSaved(target);
  }

  /** Saves every branch and tag in one file. */
  async saveBackup({ repository } = this.session()): Promise<void> {
    const target = await this.editor.pickBackupTarget(backupName(repository.name, new Date()), repository.root);
    if (!target) return;
    const note = await this.cancellable('Saving the backup…', (signal) => saveBackup(repository, target, signal));
    if (note !== undefined) this.editor.showSaved(target, note ?? undefined);
  }

  /** Creates a project from a backup. Works without a repository, because that’s when people need it. */
  async openBackup(): Promise<void> {
    const choice = await this.editor.pickBackup();
    if (!choice) return;
    const folder = await this.cancellable('Opening the backup…', (signal) => openBackup(this.runner, choice.file, choice.parent, signal));
    if (folder !== undefined) await this.editor.openFolder(folder);
  }

  /** Undefined when the user cancelled it. */
  private async cancellable<T>(title: string, task: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    try {
      return await this.editor.withProgress(title, task);
    } catch (error) {
      if (error instanceof GitError && error.kind === 'cancelled') return undefined;
      throw error;
    }
  }

  /** Plans to take a file or folder on disk out of the history of its repository. */
  async startRemoving(path: string): Promise<void> {
    this.requestOperation({ type: 'removeFromHistory', path: await this.fileInRepository(path), ignore: true });
  }

  async startRenaming(path: string): Promise<void> {
    const file = await this.fileInRepository(path);
    this.requestOperation({ type: 'renameFile', path: file, to: file });
  }

  /** Marks a file as a program, or takes the mark away. */
  async startMarking(path: string): Promise<void> {
    const file = await this.fileInRepository(path);
    this.requestOperation({ type: 'setRunnable', path: file, runnable: !(await isRunnable(this.session().repository, file)) });
  }

  /** Switches to the repository that a file belongs to. Returns the path Git uses for the file. */
  private async fileInRepository(path: string): Promise<string> {
    const find = (place: string) => {
      const owners = this.sessions.flatMap((session) => {
        const file = relative(session.repository.root, place);
        return file === '' || !isPathInside(session.repository.root, place) ? [] : [{ session, file }];
      });
      // With one repository inside another, the shortest way leads from the inner one.
      return owners.sort((a, b) => a.file.length - b.file.length)[0];
    };
    const owner = find(path) ?? find(await realPlace(path));
    if (!owner) throw new Error('This file isn’t part of an open Git repository.');
    if (owner.session !== this.active) {
      this.activate(owner.session);
      await this.refresh();
    }
    return owner.file.replaceAll('\\', '/');
  }

  private deliverPending(): void {
    const find = (role: 'primary' | 'graph') => [...this.views].find(([, view]) => view[role] && view.ready)?.[0];
    const [primary, graph] = [find('primary'), find('graph')];
    if (primary && this.pending) {
      primary({ kind: 'openOperation', operation: this.pending });
      this.pending = null;
    }
    // Without a repository there’s no list, and the start screen says what to do. It mustn’t open later.
    if (this.pendingFind && this.view.status !== 'loading' && (primary || this.view.status !== 'ready')) {
      if (this.view.status === 'ready') primary!({ kind: 'findAction' });
      this.pendingFind = false;
    }
    if (graph && this.pendingTarget) {
      graph({ kind: 'show', target: this.pendingTarget });
      this.pendingTarget = null;
    }
  }

  /** Only the newest search of a kind matters, so a new one stops the one before. */
  private async latest<T>(kind: 'history' | 'files' | 'activity', find: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.searches.get(kind)?.abort();
    const search = new AbortController();
    this.searches.set(kind, search);
    try {
      return await find(search.signal);
    } finally {
      if (this.searches.get(kind) === search) this.searches.delete(kind);
    }
  }

  private stopSearching(): void {
    for (const search of this.searches.values()) search.abort();
    this.searches.clear();
  }

  /** Opens or copies the address of a page. It’s built here, so a view can never choose where to go. */
  private async useWebsite(target: WebTarget, action: 'open' | 'copy', { repository } = this.session()): Promise<void> {
    let url: string;
    try {
      url = await websiteLink(repository, target, this.editor.settings().websites ?? {});
    } catch (error) {
      if (!(error instanceof WebsiteError && error.settings)) throw error;
      this.editor.offerSettings(`${error.message} ${error.suggestion ?? ''}`.trim(), 'gitplex.websites');
      return;
    }
    if (action === 'open') await this.editor.openWebsite(url);
    else await this.editor.copyText(url);
  }

  /** The website of a file on disk as it is in the current commit, with the lines that are selected there. */
  async linkToFile(path: string, action: 'open' | 'copy', lines?: { from: number; to: number }): Promise<void> {
    const file = await this.fileInRepository(path);
    const session = this.session();
    await this.useWebsite(await committedFile(session.repository, file, lines), action, session);
  }

  private async openWorktree(path: string): Promise<void> {
    const tree = (await listWorktrees(this.session().repository)).find((candidate) => candidate.path === path);
    if (!tree || tree.missing) throw new Error('That folder doesn’t exist anymore.');
    await this.editor.openFolder(tree.path);
  }

  private async openSubmodule(path: string): Promise<void> {
    const { repository } = this.session();
    const module = (await readSubmodules(repository)).find((candidate) => candidate.path === path);
    if (!module || module.status === 'missing') throw new Error('That repository isn’t downloaded.');
    await this.editor.openFolder(join(repository.root, path));
  }

  private async openHook(name: string): Promise<void> {
    const file = await hookFile(this.session().repository, name);
    if (!file) throw new Error('That check doesn’t exist anymore.');
    await this.editor.openFile(file);
  }

  /** Answers one message from a view. Unknown messages are ignored. */
  async receive(raw: unknown, post: Post): Promise<void> {
    const message = parseWebviewMessage(raw);
    if (!message) return;
    const { id, method, params } = message;
    try {
      post({ kind: 'response', id, ok: true, result: await this.handle(method, params, post) });
      const view = this.views.get(post);
      if (method === 'getState' && view) {
        view.ready = true;
        this.deliverPending();
      }
    } catch (error) {
      const suggestion = error instanceof GitError || error instanceof WebsiteError ? error.suggestion : undefined;
      const text = error instanceof Error ? error.message : 'Something went wrong.';
      post({ kind: 'response', id, ok: false, error: { message: text, ...(suggestion ? { suggestion } : {}) } });
    }
  }

  private async handle<M extends MethodName>(method: M, params: unknown, post: Post): Promise<unknown> {
    const session = () => this.sessionFor(post);
    const handlers: { [K in MethodName]: (params: Params<K>) => Promise<Result<K>> } = {
      getState: async () => this.view,
      getLog: ({ limit, ...filter }) => session().repository.log(limit, filter),
      getCommit: async ({ oid }) => {
        const { repository } = session();
        const [details, note] = await Promise.all([repository.commit(oid), readNote(repository, oid)]);
        return { ...details, ...note };
      },
      getNotedCommits: () => notedCommits(session().repository),
      getWhereabouts: ({ oid }) => readWhereabouts(session().repository, oid),
      searchHistory: ({ kind, query }) => this.latest('history', (signal) => this.session().repository.search(kind, query, MAX_FOUND, signal)),
      getActivity: (choice) => this.latest('activity', (signal) => readActivity(session().repository, choice, signal)),
      openActivity: () => done(this.editor.openActivity()),
      searchFiles: (search) => this.latest('files', (signal) => searchFiles(session().repository, search, signal)),
      getFileDiff: ({ path, side }) => session().service.fileDiff(path, side),
      getCommitDiff: ({ commit, path }) => session().service.commitDiff(commit, path),
      getConflict: ({ path }) => session().service.conflict(path),
      checkProject: async () => (await this.cancellable('Checking the project…', (signal) => session().service.check(signal))) ?? null,
      repairProject: async (options) => {
        const result = await this.cancellable('Repairing the project…', (signal) => session().service.repair(options, signal)).finally(() => this.refresh());
        return result ?? null;
      },
      getReleaseNotes: (versions) => readReleaseNotes(session().repository, versions),
      getRewrite: (versions) => readRewrite(session().repository, versions),
      getComparison: (versions) => readComparison(session().repository, versions),
      getOlderCommits: () => readOlderCommits(session().repository),
      getEditableCommits: () => readEditableCommits(session().repository),
      getFinishedBranches: () => readFinishedBranches(session().repository),
      getIdentity: async () => identityFrom(await readSettings(session().repository)),
      getPeople: () => readPeople(session().repository),
      getBlame: ({ path, commit, skip }) => session().service.blame(path, commit, skip),
      getTemplate: () => readTemplate(session().repository),
      getLineHistory: ({ lines }) => session().service.lineHistory(lines, MAX_FOUND),
      getStashedFiles: ({ stash }) => session().repository.stashContents(stash),
      getDeletedFiles: ({ query }) => readDeletedFiles(session().repository, query),
      getSetup: () => session().service.setup(),
      testConnection: async ({ remote }) =>
        (await this.cancellable('Testing the connection…', (signal) => testConnection(session().repository, remote, signal))) ?? null,
      getRecovery: () => session().service.recovery(),
      getRecoveryFiles: ({ entry }) => session().service.recoveryFiles(entry),
      plan: ({ operation }) => session().service.plan(operation, this.editor.settings()),
      execute: ({ operation, fingerprint }) => this.execute(operation, fingerprint, post),
      openDiff: async (target) => done(this.editor.openDiff(session().repository, target)),
      openGraph: ({ target }) => done(this.openGraph(target)),
      openLines: ({ path, side }) => done(this.editor.openLines({ root: session().repository.root, path, side })),
      openConflict: ({ path }) => done(this.editor.openConflict({ root: session().repository.root, path })),
      openSearch: ({ version }) => done(this.editor.openSearch({ root: session().repository.root, version })),
      openVersion: ({ commit, path, line }) => done(this.editor.openVersion(session().repository, commit, path, line)),
      openWhatsNew: ({ tag }) => done(this.openWhatsNew(tag, session())),
      openCompare: (versions) => done(this.editor.openCompare({ root: session().repository.root, ...versions })),
      savePatch: ({ source }) => done(this.savePatch(source, session())),
      saveArchive: ({ commit }) => done(this.saveArchive(commit, session())),
      copyIds: ({ commits }) => done(this.copyIds(commits, session().repository)),
      saveBackup: () => done(this.saveBackup(session())),
      openBackup: () => done(this.openBackup()),
      choosePatch: () => done(this.startPatch()),
      openWorktree: ({ path }) => done(this.openWorktree(path)),
      openSetup: () => done(this.editor.openSetup()),
      getWebsite: () => websiteInfo(session().repository, this.editor.settings().websites ?? {}),
      openWebsite: ({ target }) => done(this.useWebsite(target, 'open', session())),
      copyLink: ({ target }) => done(this.useWebsite(target, 'copy', session())),
      openSubmodule: ({ path }) => done(this.openSubmodule(path)),
      openHook: ({ name }) => done(this.openHook(name)),
      setMode: async ({ mode }) => {
        await this.editor.setMode(mode);
        return done(this.refresh());
      },
      selectRepository: () => done(this.selectRepository()),
      initRepository: async () => {
        await this.editor.initRepository();
        return done(this.discover());
      },
      cloneRepository: () => done(this.editor.cloneRepository()),
      showLog: async () => {
        this.editor.showLog();
        return null;
      },
    };
    return handlers[method](params as Params<M>);
  }

  private async execute(operation: OperationRequest, fingerprint: string, from: Post): Promise<OperationResult> {
    const { service } = this.sessionFor(from);
    const title = progressTitle(operation);
    this.executing++;
    let result: OperationResult;
    try {
      result = title
        ? await this.editor.withProgress(title, (signal) => service.execute(operation, fingerprint, signal))
        : await service.execute(operation, fingerprint);
    } catch (error) {
      // Changes on disk don’t count while something runs, so look for them now.
      this.executing--;
      await this.refresh();
      throw error;
    }
    this.executing--;
    if (result.status !== 'changed') {
      for (const post of this.views.keys()) if (post !== from) post({ kind: 'acted' });
    }
    await this.refresh();
    return result;
  }

  private async readState(): Promise<ViewState> {
    const { active } = this;
    if (!active) return { status: 'none', hasFolder: this.editor.folders().length > 0 };
    try {
      return {
        status: 'ready',
        repo: await active.service.state(),
        mode: this.editor.settings().mode,
        repositoryCount: this.sessions.length,
      };
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      return { status: 'error', message: error.message, suggestion: error.suggestion, canCheck: true };
    }
  }

  private createSession(repository: Repository): Session {
    return {
      repository,
      service: new OperationService(repository, { maxFileSize: () => this.editor.settings().maxFileSize }),
    };
  }

  private activate(session: Session | null): void {
    if (session === this.active) return;
    this.stopSearching();
    this.active = session;
    for (const listener of this.repositoryListeners) listener(session?.repository ?? null);
  }

  private session(): Session {
    if (!this.active) throw new Error('Open a Git repository first.');
    return this.active;
  }

  /** Uses the tab’s pinned repository root when set, falling back to the active repository. */
  private sessionFor(post: Post): Session {
    const pinnedRoot = this.views.get(post)?.root;
    if (pinnedRoot) {
      const pinned = this.sessions.find((candidate) => candidate.repository.root === pinnedRoot);
      if (!pinned) throw new Error('That repository is no longer open.');
      return pinned;
    }
    return this.session();
  }

  private publish(state: ViewState): void {
    this.view = state;
    for (const post of this.views.keys()) post({ kind: 'state', state });
    this.published++;
    // When the last view closed during the read, the state may be old by now.
    if (this.views.size > 0) this.emitCount(countState(state));
    else void this.countInBackground();
    if (this.pendingFind) this.deliverPending();
  }
}

function countState(state: ViewState): ChangeCount | null {
  if (state.status !== 'ready') return null;
  return changeCount(state.repo, state.repositoryCount > 1 ? state.repo.name : undefined);
}

async function done(work: Promise<unknown>): Promise<null> {
  await work;
  return null;
}
