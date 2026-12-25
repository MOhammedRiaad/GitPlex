import type { InProgressKind, UndoEntry } from '../../shared/types';
import { type BisectSnapshot, sameBisect } from '../git/bisect';
import type { Repository } from '../git/repository';
import { diffTrees } from '../git/trees';
import { type BranchSetting, type Moment, runInternal, type StashRef } from './moment';

/** Kept per worktree and never pushed or fetched. */
export const RESTORE_REF_PREFIX = 'refs/worktree/git-ui/';
/** Keeps the tags in restore points. A tag with a message is an object of its own, which Git would clean up. */
const TAG_PREFIX = `${RESTORE_REF_PREFIX}tags/`;
const MAX_POINTS = 50;

/**
 * operation: an action that can be undone.
 * undo:      an undo, which can itself be reversed (redo).
 * snapshot:  kept only so files can be recovered, because the action can’t be reversed as a whole.
 */
export type RestorePointKind = 'operation' | 'undo' | 'snapshot';

export interface RefChange {
  ref: string;
  before: string | null;
  after: string | null;
}

interface StoredMoment {
  headRef: string | null;
  headOid: string | null;
  inProgress: InProgressKind | null;
}

interface Metadata {
  version: 1;
  kind: RestorePointKind;
  label: string;
  time: number;
  /** The point this one took back, which counts as undone for as long as this one exists. */
  reverses?: string;
  before: StoredMoment;
  after: StoredMoment;
  refs: RefChange[];
  /** Settings of the branches in `refs`, as they were before. */
  settings: BranchSetting[];
  /** The whole list on each side, when the action changed it. */
  stashes?: { before: StashRef[]; after: StashRef[] };
  /** The search for a broken commit on each side, when the action changed it. */
  bisect?: { before: BisectSnapshot | null; after: BisectSnapshot | null };
  /** Changed files that weren’t on disk on each side, because only some folders are shown. */
  hidden?: HiddenFiles;
  trees: PointTrees;
}

interface HiddenFiles {
  before: string[];
  after: string[];
}

export interface RestorePoint extends Metadata {
  id: string;
  commit: string;
}

export interface PointTrees {
  beforeWorktree: string;
  beforeIndex: string | null;
  afterWorktree: string;
  afterIndex: string | null;
}

const TREE_NAMES: Record<keyof PointTrees, string> = {
  beforeWorktree: 'before-worktree',
  beforeIndex: 'before-index',
  afterWorktree: 'after-worktree',
  afterIndex: 'after-index',
};

/** Whether two moments are the same in every way that undo cares about. */
export function sameMoment(a: Moment, b: Moment): boolean {
  return (
    a.headRef === b.headRef &&
    a.headOid === b.headOid &&
    a.inProgress === b.inProgress &&
    a.indexTree === b.indexTree &&
    a.worktreeTree === b.worktreeTree &&
    sameStashes(a.stashes, b.stashes) &&
    sameBisect(a.bisect, b.bisect) &&
    diffRefs(a.refs, b.refs).length === 0
  );
}

export function sameStashes(a: readonly StashRef[], b: readonly StashRef[]): boolean {
  return a.length === b.length && a.every((stash, index) => stash.oid === b[index]!.oid);
}

export function diffRefs(before: Map<string, string>, after: Map<string, string>): RefChange[] {
  const changes: RefChange[] = [];
  for (const ref of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(ref) ?? null;
    const to = after.get(ref) ?? null;
    if (from !== to) changes.push({ ref, before: from, after: to });
  }
  return changes.sort((a, b) => (a.ref < b.ref ? -1 : 1));
}

export function notUndone(points: readonly RestorePoint[]): RestorePoint[] {
  const undone = new Set(points.map((point) => point.reverses));
  return points.filter((point) => !undone.has(point.id));
}

/** The point the Undo button acts on. */
export function nextUndo(points: readonly RestorePoint[]): RestorePoint | null {
  return notUndone(points).findLast((point) => point.kind === 'operation') ?? null;
}

/** The point the Redo button acts on. Any newer action ends the chance to redo. */
export function nextRedo(points: readonly RestorePoint[]): RestorePoint | null {
  const newest = notUndone(points).at(-1);
  return newest?.kind === 'undo' ? newest : null;
}

export function toUndoEntry(point: RestorePoint | null): UndoEntry | null {
  return point && { id: point.id, label: point.label, time: point.time };
}

/**
 * Stores restore points inside the repository as commits under a private ref. Git’s own cleanup
 * leaves them alone, and they disappear with the repository.
 */
export class RestorePointStore {
  constructor(
    private readonly repo: Repository,
    private readonly now: () => number = Date.now,
  ) {}

  /** Oldest first. */
  async list(): Promise<RestorePoint[]> {
    const { stdout } = await this.repo.read([
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(contents:subject)',
      RESTORE_REF_PREFIX,
    ]);
    const points: RestorePoint[] = [];
    for (const line of stdout.split('\n')) {
      const [ref, commit, json] = line.split('\0');
      if (!ref || !commit || !json) continue;
      const id = ref.slice(RESTORE_REF_PREFIX.length);
      // Anyone can write what a tag says, so never read one as a restore point.
      const metadata = /^\d+$/.test(id) ? parseMetadata(json) : null;
      if (metadata) points.push({ ...metadata, id, commit });
    }
    return points;
  }

  /** `existing` is the current list, when the caller already has it. */
  async save(input: {
    kind: RestorePointKind;
    label: string;
    before: Moment;
    after: Moment;
    reverses?: string;
    existing?: readonly RestorePoint[];
  }): Promise<RestorePoint> {
    const { before, after } = input;
    const refs = diffRefs(before.refs, after.refs);
    const branches = new Set(refs.map((change) => change.ref.replace(/^refs\/heads\//, '')));
    const points = input.existing ?? (await this.list());
    const lastId = Number(points.at(-1)?.id ?? 0);
    const id = String(Math.max(this.now(), lastId + 1)).padStart(15, '0');
    const trees: PointTrees = {
      beforeWorktree: before.worktreeTree,
      beforeIndex: before.indexTree,
      afterWorktree: after.worktreeTree,
      afterIndex: after.indexTree,
    };
    const hidden = await this.hiddenChanges(trees, before.hidden, after.hidden);
    const metadata: Metadata = {
      version: 1,
      kind: input.kind,
      label: input.label,
      time: this.now(),
      ...(input.reverses ? { reverses: input.reverses } : {}),
      before: pickStored(before),
      after: pickStored(after),
      refs,
      settings: before.settings.filter(([branch]) => branches.has(branch)),
      ...(sameStashes(before.stashes, after.stashes)
        ? {}
        : { stashes: { before: before.stashes, after: after.stashes } }),
      ...(sameBisect(before.bisect, after.bisect) ? {} : { bisect: { before: before.bisect, after: after.bisect } }),
      ...(hidden ? { hidden } : {}),
      trees,
    };
    const surplus = Math.max(0, points.length + 1 - MAX_POINTS);
    await this.keepTags(refs, points.slice(surplus));
    const commit = await this.write(id, metadata);
    await this.remove(points.slice(0, surplus).map((point) => point.id));
    return { ...metadata, id, commit };
  }

  /** Makes an existing point end at a later moment, for an action that took several steps to finish. */
  async extend(point: RestorePoint, before: Moment, after: Moment): Promise<void> {
    const changes = new Map(point.refs.map((change) => [change.ref, change]));
    for (const change of diffRefs(before.refs, after.refs)) {
      changes.set(change.ref, { ...change, before: changes.get(change.ref)?.before ?? change.before });
    }
    await this.keepTags([...changes.values()], (await this.list()).filter((other) => other.id !== point.id));
    const { id, commit: _commit, hidden: known, ...metadata } = point;
    const trees = { ...point.trees, afterWorktree: after.worktreeTree, afterIndex: after.indexTree };
    const hidden = await this.hiddenChanges(trees, new Set([...(known?.before ?? []), ...before.hidden]), after.hidden);
    await this.write(id, {
      ...metadata,
      after: pickStored(after),
      refs: [...changes.values()].filter((change) => change.before !== change.after),
      ...(hidden ? { hidden } : {}),
      trees,
    });
  }

  private async hiddenChanges(
    trees: PointTrees,
    before: ReadonlySet<string>,
    after: ReadonlySet<string>,
  ): Promise<HiddenFiles | null> {
    if (before.size === 0 && after.size === 0) return null;
    const changes = await Promise.all([
      diffTrees(this.repo, trees.beforeWorktree, trees.afterWorktree),
      trees.beforeIndex && trees.afterIndex ? diffTrees(this.repo, trees.beforeIndex, trees.afterIndex) : [],
    ]);
    const paths = [...new Set(changes.flat().map((change) => change.path))];
    return { before: paths.filter((path) => before.has(path)), after: paths.filter((path) => after.has(path)) };
  }

  async remove(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const stdin = ids.map((id) => `delete ${RESTORE_REF_PREFIX}${id}\n`).join('');
    await runInternal(this.repo, ['update-ref', '--stdin'], { stdin });
  }

  /** Holds on to the tags that changed, and lets go of those that no other point needs. */
  private async keepTags(changes: readonly RefChange[], others: readonly RestorePoint[]): Promise<void> {
    const wanted = tagObjects(changes);
    if (wanted.size === 0) return;
    const { stdout } = await this.repo.read(['for-each-ref', '--format=%(refname)', TAG_PREFIX]);
    const kept = new Set(stdout.split('\n').filter(Boolean).map((ref) => ref.slice(TAG_PREFIX.length)));
    const needed = new Set([...wanted, ...others.flatMap((point) => [...tagObjects(point.refs)])]);
    const commands = [
      ...[...wanted].filter((oid) => !kept.has(oid)).map((oid) => `create ${TAG_PREFIX}${oid} ${oid}\n`),
      ...[...kept].filter((oid) => !needed.has(oid)).map((oid) => `delete ${TAG_PREFIX}${oid}\n`),
    ];
    if (commands.length > 0) await runInternal(this.repo, ['update-ref', '--stdin'], { stdin: commands.join('') });
  }

  private async write(id: string, metadata: Metadata): Promise<string> {
    const { trees } = metadata;
    const entries = (Object.keys(TREE_NAMES) as (keyof PointTrees)[])
      .filter((key) => trees[key] !== null)
      .map((key) => `040000 tree ${trees[key]}\t${TREE_NAMES[key]}`);
    const tree = (await runInternal(this.repo, ['mktree'], { stdin: entries.join('\n') + '\n' })).stdout.trim();

    // Parents keep every commit that undo or redo may need safe from Git’s cleanup.
    const branches = metadata.refs.filter((change) => change.ref.startsWith('refs/heads/'));
    const stashes = metadata.stashes ? [...metadata.stashes.before, ...metadata.stashes.after] : [];
    const parents = new Set(
      [
        metadata.before.headOid,
        metadata.after.headOid,
        ...branches.flatMap((change) => [change.before, change.after]),
        ...stashes.map((stash) => stash.oid),
      ].filter((oid): oid is string => oid !== null),
    );
    const { stdout } = await runInternal(this.repo, ['commit-tree', tree, ...[...parents].flatMap((oid) => ['-p', oid])], {
      stdin: JSON.stringify(metadata),
      env: {
        GIT_AUTHOR_NAME: 'Git UI',
        GIT_AUTHOR_EMAIL: 'git-ui@localhost',
        GIT_COMMITTER_NAME: 'Git UI',
        GIT_COMMITTER_EMAIL: 'git-ui@localhost',
      },
    });
    const commit = stdout.trim();
    await runInternal(this.repo, ['update-ref', `${RESTORE_REF_PREFIX}${id}`, commit]);
    return commit;
  }
}

function tagObjects(changes: readonly RefChange[]): Set<string> {
  const tags = changes.filter((change) => change.ref.startsWith('refs/tags/'));
  return new Set(tags.flatMap(({ before, after }) => [before, after]).filter((oid) => oid !== null));
}

function pickStored(moment: Moment): StoredMoment {
  return { headRef: moment.headRef, headOid: moment.headOid, inProgress: moment.inProgress };
}

function parseMetadata(json: string): Metadata | null {
  try {
    const value = JSON.parse(json) as Metadata;
    return value.version === 1 ? value : null;
  } catch {
    return null;
  }
}
