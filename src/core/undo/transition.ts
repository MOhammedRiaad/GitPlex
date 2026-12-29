import { lstat, mkdir, realpath, rm, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sameBisect, writeBisectSnapshot } from '../git/bisect';
import { ignoredOnDisk } from '../git/ignoredOnDisk';
import { describeKept, keptAmong } from '../git/kept';
import { namesClash } from '../../shared/branchName';
import type { TreeChange } from '../git/parsers';
import { isObjectId, type Repository } from '../git/repository';
import { isPathInside, resolveContained } from '../git/safePath';
import { ABSENT, diffTrees, SUBMODULE } from '../git/trees';
import { type Moment, runInternal, type StashRef, withTemporaryIndex } from './moment';
import { type PointTrees, type RestorePoint, sameStashes } from './restorePoints';

export interface Reversal {
  point: RestorePoint;
  now: Moment;
  /** Files to put back, with the content they get. */
  files: TreeChange[];
  /** Changed files that belong in the index but not on disk. */
  hidden: ReadonlySet<string>;
  /** Files the action touched that were edited again since. Reversing replaces those edits. */
  edited: string[];
}

export type ReversalCheck = { ok: true; reversal: Reversal } | { ok: false; problem: string; suggestion: string };

/** Works out how to go from the end of `point` back to its start, without changing anything. */
export async function prepareReversal(
  repo: Repository,
  point: RestorePoint,
  now: Moment,
): Promise<ReversalCheck> {
  const { trees } = point;
  if (now.inProgress !== null && point.after.inProgress !== now.inProgress) {
    return {
      ok: false,
      problem: `A ${now.inProgress} is in progress.`,
      suggestion: `Finish or abort the ${now.inProgress} first.`,
    };
  }
  const movedRef = point.refs.find((change) => (now.refs.get(change.ref) ?? null) !== change.after);
  const headMoved = now.headRef !== point.after.headRef || now.headOid !== point.after.headOid;
  const stashesChanged = point.stashes !== undefined && !sameStashes(now.stashes, point.stashes.after);
  const searchChanged = point.bisect !== undefined && !sameBisect(now.bisect, point.bisect.after);
  if (movedRef || headMoved || stashesChanged || searchChanged || now.inProgress !== point.after.inProgress) {
    return {
      ok: false,
      problem: 'The repository changed after this action, so it can’t be undone safely.',
      suggestion: 'Something outside GitPlex, such as a terminal command, moved a branch or a tag, or changed the notes or stashes.',
    };
  }

  const [files, editedFiles, indexChanges, editedIndex] = await Promise.all([
    diffTrees(repo, trees.afterWorktree, trees.beforeWorktree),
    diffTrees(repo, trees.afterWorktree, now.worktreeTree),
    trees.afterIndex && trees.beforeIndex ? diffTrees(repo, trees.afterIndex, trees.beforeIndex) : [],
    trees.afterIndex && now.indexTree ? diffTrees(repo, trees.afterIndex, now.indexTree) : [],
  ]);

  // Git doesn’t report changes to these, so nothing else here would notice them.
  const kept = keptAmong(await repo.kept(), [...files, ...indexChanges].map(({ path }) => path));
  if (kept.length > 0) return { ok: false, ...describeKept(kept) };
  const hidden = staysHidden([...files, ...indexChanges], point, now);
  const visible = files.filter((file) => !hidden.has(file.path));
  const { replaced, deleted } = await blockedByHiddenFiles(repo, visible, now);
  if (deleted.length > 0) {
    const more = deleted.length > 3 ? ` and ${deleted.length - 3} more` : '';
    return {
      ok: false,
      problem: `This would delete files that aren’t in any restore point: ${deleted.slice(0, 3).join(', ')}${more}.`,
      suggestion: 'Move them somewhere else first.',
    };
  }
  const edited = new Set([...overlapping(files, editedFiles), ...overlapping(indexChanges, editedIndex), ...replaced]);
  return { ok: true, reversal: { point, now, files, hidden, edited: [...edited].sort() } };
}

/** Which of these files a sparse checkout leaves off the disk. */
function staysHidden(changes: readonly TreeChange[], point: RestorePoint, now: Moment): Set<string> {
  const before = new Set(point.hidden?.before);
  const after = new Set(point.hidden?.after);
  const isHidden = ({ path }: TreeChange) => {
    // Someone chose other folders since, and that choice still counts.
    if (after.has(path) !== now.hidden.has(path)) return now.hidden.has(path);
    return before.has(path);
  };
  return new Set(changes.filter((change) => change.mode !== ABSENT && isHidden(change)).map((change) => change.path));
}

/** Carries out a reversal. Files come first, so a file that can’t be written leaves branches alone. */
export async function applyReversal(repo: Repository, reversal: Reversal): Promise<void> {
  const { point, now } = reversal;
  const { trees } = point;
  await restoreFiles(repo, trees.beforeWorktree, reversal);
  await restoreIndex(repo, trees, now, reversal.hidden);
  if (now.inProgress) await runInternal(repo, [now.inProgress, '--quit']);
  await restoreRefs(repo, point);
  if (point.stashes) await restoreStashes(repo, point.stashes.after, point.stashes.before);
  if (point.bisect) await writeBisectSnapshot(repo, point.bisect.before);
  await runInternal(repo, ['update-index', '-q', '--refresh'], { okCodes: [0, 1] });
}

/** Git can only add and remove stashes at the top, so replace everything above the part that stays. */
async function restoreStashes(repo: Repository, from: readonly StashRef[], to: readonly StashRef[]): Promise<void> {
  let same = 0;
  while (same < Math.min(from.length, to.length) && from.at(-1 - same)!.oid === to.at(-1 - same)!.oid) same++;
  for (let i = same; i < from.length; i++) await runInternal(repo, ['stash', 'drop', '--quiet', 'stash@{0}']);
  for (const { oid, message } of to.slice(0, to.length - same).reverse()) {
    if (!isObjectId(oid)) throw new Error('Invalid stash object ID in restore point.');
    await runInternal(repo, ['stash', 'store', '--message', message, oid]);
  }
}

/** Paths in `changes` that are also in `others`, counting a file and a folder of the same name. */
export function overlapping(changes: readonly { path: string }[], others: readonly { path: string }[]): string[] {
  const exact = new Set(others.map((o) => o.path));
  const folders = new Set(others.flatMap((o) => parentFolders(o.path)));
  return changes
    .map((c) => c.path)
    .filter((path) => exact.has(path) || folders.has(path) || parentFolders(path).some((folder) => exact.has(folder)));
}

function parentFolders(path: string): string[] {
  const parts = path.split('/');
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'));
}

/**
 * Ignored files and very large ones aren’t in any restore point, so check the disk before putting a file
 * in their place. `deleted` are those that only stand in the way: in a folder that becomes a file, or as a
 * file that becomes a folder.
 */
async function blockedByHiddenFiles(
  repo: Repository,
  files: readonly TreeChange[],
  now: Moment,
): Promise<{ replaced: string[]; deleted: string[] }> {
  const created = files.filter((file) => file.oldMode === ABSENT && file.mode !== SUBMODULE);
  const leaving = new Map(files.filter((file) => file.mode === ABSENT).map(({ path }) => [path.toLowerCase(), path]));
  const look = (path: string) => lstat(join(repo.root, path), { bigint: true }).catch(() => null);
  const exists = await Promise.all(
    created.map(async ({ path }) => {
      const info = await look(path);
      if (!info || info.isDirectory()) return false;
      // Where upper and lower case don’t matter, this finds the file that only gets its other name back.
      const old = leaving.get(path.toLowerCase());
      return old === undefined || old === path || (await look(old))?.ino !== info.ino;
    }),
  );
  const written = files.filter((file) => file.mode !== ABSENT && file.mode !== SUBMODULE);
  const own = new Set(written.map((file) => file.path));
  const skipped = overlapping(now.skipped.map((path) => ({ path: path.replace(/\/$/, '') })), written);
  const lost = new Set([...(await ignoredOnDisk(repo, [...own])), ...skipped]);
  return {
    replaced: created.filter((_, index) => exists[index]).map((file) => file.path),
    deleted: [...lost].filter((path) => !own.has(path)).sort(),
  };
}

async function restoreFiles(repo: Repository, tree: string, { files, hidden }: Reversal): Promise<void> {
  const root = await realpath(repo.root);
  // An empty folder is how Git shows a submodule that isn’t downloaded. Without it, it looks deleted.
  for (const file of files) {
    if (file.mode === SUBMODULE && file.oldMode === ABSENT) {
      const check = await resolveContained(root, file.path, { noFollowLeaf: true });
      if (!check.inside) throw new Error(`“${file.path}” is behind a link that leads outside the repository.`);
      await mkdir(check.path, { recursive: true });
    }
    if (file.mode === ABSENT && file.oldMode === SUBMODULE) {
      const check = await resolveContained(root, file.path, { noFollowLeaf: true });
      if (check.inside) await rmdir(check.path).catch(() => undefined);
    }
  }
  const relevant = files.filter((file) => file.mode !== SUBMODULE && file.oldMode !== SUBMODULE);
  for (const file of relevant) {
    // A conflict can put a hidden file on disk, and then it has to go again.
    const goesAway = file.mode === ABSENT || (hidden.has(file.path) && file.oldMode !== ABSENT);
    if (goesAway) await removeFile(root, file.path);
  }
  const written = relevant.filter((file) => file.mode !== ABSENT && !hidden.has(file.path));
  if (written.length === 0) return;
  await withTemporaryIndex(
    repo,
    async (env) => {
      await runInternal(repo, ['read-tree', tree], { env });
      await runInternal(repo, ['checkout-index', '--force', '-z', '--stdin'], {
        env,
        stdin: written.map((file) => file.path + '\0').join(''),
      });
    },
    { empty: true },
  );
}

async function removeFile(root: string, path: string): Promise<void> {
  const target = join(root, path);
  const folder = await realpath(dirname(target)).catch(() => null);
  if (folder === null) return;
  if (!isPathInside(root, folder)) {
    throw new Error(`“${path}” is behind a link that leads outside the repository.`);
  }
  // When a folder took its place, the file is gone already.
  if ((await lstat(target).catch(() => null))?.isDirectory()) return;
  await rm(target, { force: true });
  // Git doesn’t track folders, so remove the ones this leaves empty.
  for (let parent = dirname(target); parent !== root; parent = dirname(parent)) {
    const next = dirname(parent);
    if (next === parent) return;
    try {
      await rmdir(parent);
    } catch {
      return;
    }
  }
}

async function restoreIndex(
  repo: Repository,
  trees: PointTrees,
  now: Moment,
  hidden: ReadonlySet<string>,
): Promise<void> {
  await restoreEntries(repo, trees, now);
  if (hidden.size === 0) return;
  // New entries start out as files that should be on disk.
  const stdin = [...hidden].map((path) => `${path}\0`).join('');
  await runInternal(repo, ['update-index', '--skip-worktree', '-z', '--stdin'], { stdin });
}

/** Takes back what’s staged, and leaves the files on disk alone. */
export async function resetIndex(repo: Repository, tree: string): Promise<void> {
  // Resetting keeps the marks on files that aren’t supposed to be on disk. Only reading loses them.
  await runInternal(repo, ['read-tree', '--reset', '-i', tree]);
}

async function restoreEntries(repo: Repository, trees: PointTrees, now: Moment): Promise<void> {
  if (trees.beforeIndex === null) return;
  if (trees.afterIndex === null || now.indexTree === null || now.indexTree === trees.afterIndex) {
    if (now.indexTree !== trees.beforeIndex) await resetIndex(repo, trees.beforeIndex);
    return;
  }
  // Something else was staged since. Put back only the entries the action changed.
  const changes = await diffTrees(repo, trees.afterIndex, trees.beforeIndex);
  if (changes.length === 0) return;
  const removals = changes.filter((c) => c.mode === ABSENT);
  const updates = changes.filter((c) => c.mode !== ABSENT);
  const stdin = [...removals, ...updates].map((c) => `${c.mode} ${c.oid}\t${c.path}\0`).join('');
  await runInternal(repo, ['update-index', '-z', '--index-info'], { stdin });
}

async function restoreRefs(repo: Repository, point: RestorePoint): Promise<void> {
  const message = `gitplex: ${point.kind === 'undo' ? 'redo' : 'undo'} ${point.label}`;
  const transaction = async (commands: string[]) => {
    if (commands.length === 0) return;
    await runInternal(repo, ['update-ref', '-m', message, '-z', '--stdin'], { stdin: commands.join('') });
  };
  // Windows and macOS can’t hold two tags whose names differ only in case, or where one is the folder of the
  // other. So a tag that’s going away may have to go before the one that comes back.
  const coming = point.refs.filter((change) => change.after === null && change.ref.startsWith('refs/tags/')).map((change) => change.ref);
  const inTheWay = point.refs.filter((change) => change.before === null && coming.some((ref) => namesClash(ref, change.ref)));
  await transaction(inTheWay.map((change) => `delete ${change.ref}\0${change.after}\0`));
  await transaction(
    point.refs
      .filter((change) => change.before !== null)
      .map((change) =>
        change.after === null
          ? `create ${change.ref}\0${change.before}\0`
          : `update ${change.ref}\0${change.before}\0${change.after}\0`,
      ),
  );
  // Move HEAD before deleting refs, because the current branch may be one of them.
  if (point.before.headRef !== null) {
    if (point.before.headRef !== point.after.headRef) {
      await runInternal(repo, ['symbolic-ref', '-m', message, 'HEAD', point.before.headRef]);
    }
  } else if (point.before.headOid !== null) {
    await runInternal(repo, ['update-ref', '--no-deref', '-m', message, 'HEAD', point.before.headOid]);
  }
  const deleted = point.refs.filter((change) => change.before === null);
  await transaction(deleted.filter((change) => !inTheWay.includes(change)).map((change) => `delete ${change.ref}\0${change.after}\0`));

  for (const { ref } of deleted) {
    if (!ref.startsWith('refs/heads/')) continue;
    // Fails when the branch had no settings, which is fine.
    await runInternal(repo, ['config', '--local', '--remove-section', '--', `branch.${ref.slice(11)}`], {
      okCodes: [0, 1, 5, 128],
    });
  }
  const recreated = new Set(
    point.refs.filter((c) => c.after === null && c.ref.startsWith('refs/heads/')).map((c) => c.ref.slice(11)),
  );
  for (const [branch, key, value] of point.settings) {
    if (recreated.has(branch)) {
      await runInternal(repo, ['config', '--local', '--add', '--', `branch.${branch}.${key}`, value]);
    }
  }
}
