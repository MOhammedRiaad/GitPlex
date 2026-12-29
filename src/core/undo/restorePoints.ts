import type { InProgressKind, UndoEntry } from '../../shared/types';
import { BISECT_FILES, type BisectSnapshot, isValidBisectRef, sameBisect } from '../git/bisect';
import { isObjectId, type Repository } from '../git/repository';
import { diffTrees } from '../git/trees';
import { type BranchSetting, type Moment, runInternal, type StashRef } from './moment';

/** Kept per worktree. Only `--mirror` pushes, clones or fetches them, because that takes every ref. */
export const RESTORE_REF_PREFIX = 'refs/worktree/gitplex/';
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

/** The stashes before the first step and after the last one. One can wait in between, and be used up at the end. */
function extendStashes(known: RestorePoint['stashes'], before: StashRef[], after: StashRef[]): Pick<RestorePoint, 'stashes'> {
  // Someone changed them in the meantime, and undo shouldn’t reverse that.
  if (known && !sameStashes(known.after, before)) return { stashes: known };
  const start = known?.before ?? before;
  return sameStashes(start, after) ? {} : { stashes: { before: start, after } };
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
    const branches = new Set(refs.filter((change) => change.ref.startsWith('refs/heads/')).map((change) => change.ref.slice(11)));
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
    const evicted = points.slice(0, surplus);
    const evictedHadTags = evicted.some((point) => tagObjects(point.refs).size > 0);
    await this.keepTags(refs, points.slice(surplus), evictedHadTags);
    const commit = await this.write(id, metadata);
    await this.remove(evicted.map((point) => point.id), { cleanTags: false });
    return { ...metadata, id, commit };
  }

  /** Makes an existing point end at a later moment, for an action that took several steps to finish. */
  async extend(point: RestorePoint, before: Moment, after: Moment): Promise<void> {
    const changes = new Map(point.refs.map((change) => [change.ref, change]));
    for (const change of diffRefs(before.refs, after.refs)) {
      changes.set(change.ref, { ...change, before: changes.get(change.ref)?.before ?? change.before });
    }
    await this.keepTags([...changes.values()], (await this.list()).filter((other) => other.id !== point.id));
    const { id, commit: _commit, hidden: known, stashes: used, ...metadata } = point;
    const trees = { ...point.trees, afterWorktree: after.worktreeTree, afterIndex: after.indexTree };
    const hidden = await this.hiddenChanges(trees, new Set([...(known?.before ?? []), ...before.hidden]), after.hidden);
    await this.write(id, {
      ...metadata,
      after: pickStored(after),
      refs: [...changes.values()].filter((change) => change.before !== change.after),
      ...(hidden ? { hidden } : {}),
      ...extendStashes(used, before.stashes, after.stashes),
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

  async remove(ids: readonly string[], options: { cleanTags?: boolean } = {}): Promise<void> {
    if (ids.length === 0) return;
    const stdin = ids.map((id) => `delete ${RESTORE_REF_PREFIX}${id}\n`).join('');
    await runInternal(this.repo, ['update-ref', '--stdin'], { stdin });
    if (options.cleanTags !== false) {
      await this.keepTags([], await this.list(), true);
    }
  }

  /** Holds on to the tags that changed, and lets go of those that no other point needs. */
  private async keepTags(changes: readonly RefChange[], others: readonly RestorePoint[], prune = false): Promise<void> {
    const wanted = tagObjects(changes);
    if (wanted.size === 0 && !prune) return;
    const { stdout } = await this.repo.read(['for-each-ref', '--format=%(refname)', TAG_PREFIX]);
    const kept = new Set(stdout.split(/\r?\n/).filter(Boolean).map((ref) => ref.slice(TAG_PREFIX.length)));
    if (wanted.size === 0 && kept.size === 0) return;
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
    // Also for notes, so that the ones an undo or redo brings back are still there.
    const branches = metadata.refs.filter((change) => change.ref.startsWith('refs/heads/') || change.ref.startsWith('refs/notes/'));
    const stashes = metadata.stashes ? [...metadata.stashes.before, ...metadata.stashes.after] : [];
    const parents = new Set(
      [
        metadata.before.headOid,
        metadata.after.headOid,
        ...branches.flatMap((change) => [change.before, change.after]),
        ...stashes.map((stash) => stash.oid),
      ].filter((oid): oid is string => oid !== null),
    );
    const by = `GitPlex <gitplex@localhost> ${Math.floor(Date.now() / 1000)} +0000`;
    const content = [`tree ${tree}`, ...[...parents].map((oid) => `parent ${oid}`), `author ${by}`, `committer ${by}`, '', JSON.stringify(metadata)].join('\n');
    // Not commit-tree, which takes parents only as arguments. Windows can’t start a program with thousands of them.
    const { stdout } = await runInternal(this.repo, ['hash-object', '-t', 'commit', '-w', '--stdin'], { stdin: content });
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

const KINDS = new Set<RestorePointKind>(['operation', 'undo', 'snapshot']);
const IN_PROGRESS = new Set<InProgressKind>(['merge', 'rebase', 'cherry-pick', 'revert']);
const ALLOWED_BISECT_FILES = new Set<string>(BISECT_FILES);

function isSafeRef(ref: unknown): ref is string {
  return (
    typeof ref === 'string' &&
    (ref.startsWith('refs/heads/') || ref.startsWith('refs/tags/') || ref.startsWith('refs/notes/')) &&
    !/[\s\0]/.test(ref)
  );
}

function isValidMoment(value: unknown): value is StoredMoment {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  return (
    (m['headRef'] === null || (typeof m['headRef'] === 'string' && m['headRef'].startsWith('refs/heads/') && !/[\s\0]/.test(m['headRef']))) &&
    (m['headOid'] === null || (typeof m['headOid'] === 'string' && isObjectId(m['headOid']))) &&
    (m['inProgress'] === null || (typeof m['inProgress'] === 'string' && IN_PROGRESS.has(m['inProgress'] as InProgressKind)))
  );
}

function isValidBisectSnapshot(value: unknown): value is BisectSnapshot | null {
  if (value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const snap = value as Record<string, unknown>;
  if (!snap['files'] || typeof snap['files'] !== 'object' || !snap['refs'] || typeof snap['refs'] !== 'object') return false;
  for (const [k, v] of Object.entries(snap['files'] as Record<string, unknown>)) {
    if (!ALLOWED_BISECT_FILES.has(k) || typeof v !== 'string') return false;
  }
  for (const [ref, oid] of Object.entries(snap['refs'] as Record<string, unknown>)) {
    if (!isValidBisectRef(ref) || typeof oid !== 'string' || !isObjectId(oid)) return false;
  }
  return true;
}

function parseMetadata(json: string): Metadata | null {
  try {
    const value = JSON.parse(json) as Partial<Metadata> | null;
    if (!value || typeof value !== 'object' || value.version !== 1) return null;
    if (!KINDS.has(value.kind as RestorePointKind) || typeof value.label !== 'string' || typeof value.time !== 'number') return null;
    if (!isValidMoment(value.before) || !isValidMoment(value.after)) return null;
    if (!value.trees || typeof value.trees !== 'object') return null;
    const { beforeWorktree, beforeIndex, afterWorktree, afterIndex } = value.trees;
    if (!isObjectId(beforeWorktree) || !isObjectId(afterWorktree)) return null;
    if ((beforeIndex !== null && !isObjectId(beforeIndex)) || (afterIndex !== null && !isObjectId(afterIndex))) return null;
    if (!Array.isArray(value.refs) || !Array.isArray(value.settings)) return null;
    for (const change of value.refs) {
      if (
        !change ||
        !isSafeRef(change.ref) ||
        (change.before !== null && !isObjectId(change.before)) ||
        (change.after !== null && !isObjectId(change.after))
      ) {
        return null;
      }
    }
    if (value.stashes !== undefined) {
      const validStashes = (list: unknown) =>
        Array.isArray(list) &&
        list.every((s) => s && typeof s === 'object' && typeof s.oid === 'string' && isObjectId(s.oid) && typeof s.message === 'string');
      if (!validStashes(value.stashes.before) || !validStashes(value.stashes.after)) return null;
    }
    if (value.bisect !== undefined) {
      if (!isValidBisectSnapshot(value.bisect.before) || !isValidBisectSnapshot(value.bisect.after)) return null;
    }
    return value as Metadata;
  } catch {
    return null;
  }
}
