import { z } from 'zod';
import type { WebviewMessage } from '../shared/protocol';

/** Messages come from a web page, so check their shape before acting on them. */

const text = z
  .string()
  .max(100_000)
  .refine((value) => !value.includes('\0'));
const path = z
  .string()
  .min(1)
  .max(10_000)
  .refine(
    (value) =>
      value !== '.' &&
      !value.includes('\0') &&
      !value.split(/[\\/]/).includes('..') &&
      !/^([a-zA-Z]:|[\\/])/.test(value),
  );
const paths = z.array(path).min(1);
/** For forms, where nothing is chosen at first. The planner asks for a choice. */
const anyPaths = z.array(path);
// eslint-disable-next-line no-control-regex
const revision = z.string().min(1).max(1000).refine((value) => !value.startsWith('-') && !/[\x00-\x1f\x7f]/.test(value));
/** A branch or tag by its full name. Characters that Git doesn’t allow in one would make it something else. */
// eslint-disable-next-line no-control-regex
export const fullRef = z.string().max(1000).regex(/^refs\/(?:heads|remotes|tags)\/(?!.*(?:\.\.|@\{))[^\x00-\x20\x7f~^:?*[\\]+$/);
export const oid = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

/** Several selected commits. */
export const commitIds = z
  .array(oid)
  .min(2)
  .max(200)
  .refine((ids) => new Set(ids).size === ids.length);

/** Says which content something was chosen from. */
const contentId = z.string().regex(/^[0-9a-f]{16}$/);
const lines = z.strictObject({
  path,
  diff: contentId,
  lines: z.array(z.number().int().min(0).max(10_000_000)).min(1).max(100_000),
});
const side = z.enum(['staged', 'unstaged']);
// Only compared with the folders Git lists or picked patch files, never used as-is.
const folderPath = z
  .string()
  .min(1)
  .max(10_000)
  .refine((value) => !value.includes('\0'));

const hookName = z.string().regex(/^[a-z-]{1,50}$/);

const entry = z.string().regex(/^\d{1,20}$/);

const lineNumber = z.number().int().min(1).max(10_000_000);
const lineRange = z
  .strictObject({ path, commit: oid, from: lineNumber, to: lineNumber })
  .refine(({ from, to }) => from <= to);

const branchRef = fullRef.refine((value) => !value.startsWith('refs/tags/'));
const webTarget = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('project') }),
    z.strictObject({ kind: z.literal('branch'), ref: branchRef }),
    z.strictObject({ kind: z.literal('commit'), commit: oid }),
    z.strictObject({ kind: z.literal('file'), commit: oid, path, from: lineNumber.optional(), to: lineNumber.optional() }),
    z.strictObject({ kind: z.literal('pullRequest'), ref: fullRef.refine((value) => value.startsWith('refs/heads/')) }),
  ])
  .refine((target) => target.kind !== 'file' || (target.from === undefined ? target.to === undefined : target.to !== undefined && target.from <= target.to));

/** Whether other branches come along. */
const along = z.boolean().optional();

export const operationSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('stage'), paths }),
  z.strictObject({ type: z.literal('unstage'), paths }),
  z.strictObject({ type: z.literal('discard'), paths }),
  lines.extend({ type: z.literal('stageLines') }),
  lines.extend({ type: z.literal('unstageLines') }),
  lines.extend({ type: z.literal('discardLines') }),
  z.strictObject({ type: z.literal('commit'), message: text, amend: z.boolean(), all: z.boolean(), skipHooks: z.boolean().optional(), coAuthors: z.array(z.strictObject({ name: text, email: text })).max(50).optional(), empty: z.boolean().optional() }),
  z.strictObject({ type: z.literal('uncommit') }),
  // Names are checked by the planner, which explains what's wrong with them.
  z.strictObject({
    type: z.literal('createBranch'),
    name: text,
    startPoint: z.union([fullRef, oid]).optional(),
    checkout: z.boolean(),
  }),
  z.strictObject({ type: z.literal('switchBranch'), branch: revision }),
  z.strictObject({ type: z.literal('trackBranch'), remoteBranch: revision }),
  z.strictObject({ type: z.literal('checkoutCommit'), commit: oid }),
  z.strictObject({ type: z.literal('renameBranch'), from: revision, to: text }),
  z.strictObject({ type: z.literal('deleteBranch'), branch: revision, force: z.boolean() }),
  z.strictObject({ type: z.literal('deleteBranches'), branches: z.array(revision).max(500) }),
  z.strictObject({ type: z.literal('updateBranch'), branch: revision }),
  z.strictObject({ type: z.literal('updateFork'), from: revision, branch: revision, push: z.boolean() }),
  z.strictObject({ type: z.literal('setUpstream'), branch: revision, upstream: revision.nullable() }),
  z.strictObject({
    type: z.literal('merge'),
    source: revision,
    strategy: z.enum(['auto', 'no-ff', 'ff-only', 'squash', 'rebase']),
    prefer: z.enum(['ours', 'theirs']).optional(),
    along,
  }),
  z.strictObject({
    type: z.literal('moveBranch'),
    commit: oid,
    keep: z.enum(['staged', 'unstaged', 'uncommitted', 'nothing']),
  }),
  z.strictObject({ type: z.literal('revert'), commit: oid }),
  z.strictObject({ type: z.literal('revertCommits'), commits: z.array(oid).max(200) }),
  // Typed by hand, so the planner says what’s wrong with it.
  z.strictObject({ type: z.literal('removeFromHistory'), path: text, ignore: z.boolean() }),
  z.strictObject({ type: z.literal('goBack'), commit: oid, message: text }),
  z.strictObject({ type: z.literal('combineCommits'), commit: oid, message: text }),
  z.strictObject({ type: z.literal('cherryPick'), commit: oid }),
  z.strictObject({
    type: z.literal('pickFiles'),
    commit: oid,
    paths: anyPaths,
    reverse: z.boolean(),
    as: z.enum(['commit', 'changes']),
    message: text,
  }),
  z.strictObject({ type: z.literal('copyCommits'), commits: z.array(oid).max(200) }),
  z.strictObject({ type: z.literal('changeAuthor'), commit: oid, name: text, email: text, newer: z.boolean(), along }),
  z.strictObject({
    type: z.literal('rebase'),
    base: oid.nullable(),
    items: z
      .array(
        z.strictObject({
          commit: oid,
          action: z.enum(['pick', 'reword', 'edit', 'squash', 'fixup', 'drop']),
          message: text.optional(),
        }),
      )
      .min(1)
      .max(200),
    along,
  }),
  z.strictObject({
    type: z.literal('splitCommit'),
    commit: oid,
    paths: anyPaths,
    lines: z.array(lines).min(1).max(100).optional(),
    first: text,
    second: text,
    along,
  }),
  z.strictObject({ type: z.literal('spreadChanges'), pushed: z.boolean(), along }),
  z.strictObject({ type: z.literal('addToCommit'), commit: oid.or(z.literal('')), along }),
  z.strictObject({ type: z.literal('moveCommits'), commit: oid.or(z.literal('')), name: text }),
  // Only files that were picked before get read.
  z.strictObject({ type: z.literal('applyPatch'), file: folderPath, as: z.enum(['commits', 'changes']) }),
  z.strictObject({ type: z.literal('ignore'), path, pattern: text, shared: z.boolean() }),
  z.strictObject({ type: z.literal('skipInBlame'), commit: oid }),
  z.strictObject({ type: z.literal('fixLineEndings') }),
  z.strictObject({ type: z.literal('renameFile'), path, to: text }),
  z.strictObject({ type: z.literal('setRunnable'), path, runnable: z.boolean() }),
  z.strictObject({ type: z.literal('keepToYourself'), path, keep: z.boolean() }),
  z.strictObject({ type: z.literal('takeVersion'), commit: oid, paths: paths.max(100) }),
  z.strictObject({ type: z.literal('stash'), message: text, untracked: z.boolean(), paths: anyPaths.optional() }),
  z.strictObject({ type: z.literal('applyStash'), stash: oid, keep: z.boolean() }),
  z.strictObject({ type: z.literal('dropStash'), stash: oid }),
  z.strictObject({ type: z.literal('takeStashed'), stash: oid, paths: paths.max(100) }),
  z.strictObject({ type: z.literal('branchFromStash'), stash: oid, name: text }),
  z.strictObject({ type: z.literal('resolve'), paths, side: z.enum(['ours', 'theirs']) }),
  z.strictObject({
    type: z.literal('resolvePlaces'),
    path,
    conflict: contentId,
    choices: z.array(z.enum(['ours', 'theirs', 'ours-theirs', 'theirs-ours']).nullable()).min(1).max(5000),
  }),
  z.strictObject({ type: z.literal('restoreFiles'), entry, paths }),
  z.strictObject({ type: z.literal('bisectStart'), good: text }),
  z.strictObject({ type: z.literal('bisectMark'), answer: z.enum(['good', 'bad', 'skip']) }),
  z.strictObject({ type: z.literal('bisectReset') }),
  z.strictObject({ type: z.literal('bisectRun'), command: text }),
  z.strictObject({ type: z.literal('addWorktree'), branch: text, create: z.boolean(), folder: text }),
  z.strictObject({ type: z.literal('removeWorktree'), path: folderPath }),
  z.strictObject({ type: z.literal('updateSubmodules'), paths, latest: z.boolean() }),
  z.strictObject({ type: z.literal('addSubmodule'), url: text, folder: text }),
  z.strictObject({ type: z.literal('removeSubmodule'), path }),
  z.strictObject({ type: z.literal('showFolders'), folders: z.array(path).max(5000) }),
  z.strictObject({ type: z.literal('showAllFolders') }),
  z.strictObject({ type: z.literal('trackLargeFiles'), pattern: text }),
  z.strictObject({ type: z.literal('untrackLargeFiles'), pattern: text }),
  z.strictObject({ type: z.literal('downloadLargeFiles') }),
  z.strictObject({ type: z.literal('addHook'), name: z.enum(['pre-commit', 'pre-push']), command: text }),
  z.strictObject({ type: z.literal('toggleHook'), name: hookName, enabled: z.boolean() }),
  z.strictObject({
    type: z.literal('startSigning'),
    format: z.enum(['openpgp', 'ssh']),
    key: z
      .string()
      .min(1)
      .max(10_000)
      .refine((value) => !value.includes('\0')),
    everywhere: z.boolean(),
  }),
  z.strictObject({ type: z.literal('stopSigning') }),
  z.strictObject({ type: z.literal('createTag'), name: text, commit: oid, message: text }),
  z.strictObject({ type: z.literal('deleteTag'), tag: revision, onRemote: z.boolean().optional() }),
  z.strictObject({ type: z.literal('pushTag'), tag: revision }),
  z.strictObject({ type: z.literal('renameTag'), tag: revision, to: z.string().max(1000), onRemote: z.boolean().optional() }),
  z.strictObject({ type: z.literal('pushAllTags') }),
  z.strictObject({ type: z.literal('addRemote'), name: text, url: text }),
  z.strictObject({ type: z.literal('editRemote'), remote: revision, name: text, url: text }),
  z.strictObject({ type: z.literal('removeRemote'), remote: revision }),
  z.strictObject({ type: z.literal('deleteRemoteBranch'), branch: revision }),
  z.strictObject({ type: z.literal('setIdentity'), name: text, email: text, everywhere: z.boolean() }),
  z.strictObject({
    type: z.literal('setPreference'),
    name: z.enum(['rememberConflicts', 'showOriginal', 'pruneBranches', 'pushTags', 'longPaths', 'fileWatcher', 'untrackedCache', 'commitGraph']),
    enabled: z.boolean(),
  }),
  z.strictObject({ type: z.literal('setNote'), commit: oid, text }),
  z.strictObject({ type: z.literal('pushNotes'), remote: revision }),
  z.strictObject({ type: z.literal('getNotes'), remote: revision }),
  z.strictObject({ type: z.literal('forgetSolution'), path }),
  z.strictObject({ type: z.literal('forgetAllSolutions') }),
  z.strictObject({ type: z.literal('optimize') }),
  z.strictObject({ type: z.literal('deleteIgnored'), paths: paths.max(5000) }),
  z.strictObject({ type: z.literal('fetch'), prune: z.boolean() }),
  z.strictObject({ type: z.literal('getFullHistory'), branches: z.boolean() }),
  z.strictObject({ type: z.literal('pull'), strategy: z.enum(['merge', 'rebase', 'ff-only']), along }),
  z.strictObject({ type: z.literal('getPullRequest'), which: text, remote: revision.optional() }),
  z.strictObject({ type: z.literal('push'), force: z.boolean(), remote: revision.optional(), upTo: oid.optional() }),
  z.strictObject({ type: z.literal('continue') }),
  z.strictObject({ type: z.literal('skip') }),
  z.strictObject({ type: z.literal('abort') }),
  z.strictObject({ type: z.literal('undo') }),
  z.strictObject({ type: z.literal('redo') }),
]);

const empty = z.strictObject({});
const request = <M extends string, P extends z.ZodType>(method: M, params: P) =>
  z.strictObject({ kind: z.literal('request'), id: z.number().int(), method: z.literal(method), params });

const messageSchema = z.discriminatedUnion('method', [
  request('getState', empty),
  request(
    'getLog',
    z.strictObject({
      limit: z.number().int().min(1).max(100_000),
      refs: z.array(fullRef).min(1).max(200).optional(),
      firstParent: z.boolean().optional(),
    }),
  ),
  request('getCommit', z.strictObject({ oid })),
  request('getNotedCommits', empty),
  request('getWhereabouts', z.strictObject({ oid })),
  request(
    'searchHistory',
    z.strictObject({
      kind: z.enum(['message', 'text', 'file']),
      query: z.string().min(1).max(1000).refine((value) => !/[\0\n]/.test(value)),
    }),
  ),
  request(
    'searchFiles',
    z.strictObject({
      version: revision,
      query: z.string().min(1).max(1000).refine((value) => !/[\0\r\n]/.test(value)),
      matchCase: z.boolean(),
      pattern: z.boolean(),
    }),
  ),
  request('openSearch', z.strictObject({ version: revision })),
  request('getActivity', z.strictObject({ period: z.enum(['30d', '90d', 'year', 'all']), ref: fullRef.nullable() })),
  request('openActivity', empty),
  request('openVersion', z.strictObject({ commit: oid, path, line: z.number().int().min(1).max(100_000_000) })),
  request('getFileDiff', z.strictObject({ path, side })),
  request('getCommitDiff', z.strictObject({ commit: oid, path })),
  request('getConflict', z.strictObject({ path })),
  request('checkProject', empty),
  request('repairProject', z.strictObject({ download: z.boolean() })),
  request('getReleaseNotes', z.strictObject({ left: revision.nullable(), right: revision })),
  request('getRewrite', z.strictObject({ left: revision, right: revision })),
  request('getComparison', z.strictObject({ left: revision, right: revision, whole: z.boolean() })),
  request('getOlderCommits', empty),
  request('getEditableCommits', empty),
  request('getFinishedBranches', empty),
  request('getIdentity', empty),
  request('getPeople', empty),
  request('getBlame', z.strictObject({ path, commit: oid.nullable(), skip: z.boolean().optional() })),
  request('getTemplate', empty),
  request('getLineHistory', z.strictObject({ lines: lineRange })),
  request('getStashedFiles', z.strictObject({ stash: oid })),
  request('getDeletedFiles', z.strictObject({ query: z.string().max(1000).refine((value) => !/[\0\n]/.test(value)) })),
  request('getSetup', empty),
  request('getRecovery', empty),
  request('getRecoveryFiles', z.strictObject({ entry })),
  request('plan', z.strictObject({ operation: operationSchema })),
  request('execute', z.strictObject({ operation: operationSchema, fingerprint: z.string().max(100) })),
  request(
    'openDiff',
    z.strictObject({
      path,
      origPath: path.optional(),
      side: z.enum(['staged', 'unstaged', 'conflicted']).optional(),
      commit: oid.optional(),
      from: oid.optional(),
    }),
  ),
  request(
    'openGraph',
    z.strictObject({
      target: z
        .union([z.strictObject({ commit: oid }), z.strictObject({ file: path }), z.strictObject({ lines: lineRange })])
        .optional(),
    }),
  ),
  request('openLines', z.strictObject({ path, side })),
  request('openConflict', z.strictObject({ path })),
  request('openWhatsNew', z.strictObject({ tag: revision })),
  request('openCompare', z.strictObject({ left: revision, right: revision, commits: z.boolean().optional() })),
  request(
    'savePatch',
    z.strictObject({
      source: z.union([z.strictObject({ staged: z.literal(true) }), z.strictObject({ last: oid, after: oid.nullable() })]),
    }),
  ),
  request('choosePatch', empty),
  request('saveArchive', z.strictObject({ commit: oid })),
  request('copyIds', z.strictObject({ commits: commitIds })),
  request('saveBackup', empty),
  request('testConnection', z.strictObject({ remote: revision })),
  request('openBackup', empty),
  request('openWorktree', z.strictObject({ path: folderPath })),
  request('openSetup', empty),
  request('getWebsite', empty),
  request('openWebsite', z.strictObject({ target: webTarget })),
  request('copyLink', z.strictObject({ target: webTarget })),
  request('openSubmodule', z.strictObject({ path })),
  request('openHook', z.strictObject({ name: hookName })),
  request('setMode', z.strictObject({ mode: z.enum(['beginner', 'expert']) })),
  request('selectRepository', empty),
  request('initRepository', empty),
  request('cloneRepository', empty),
  request('showLog', empty),
]);

/** The message, or null when it isn’t one we know. */
export function parseWebviewMessage(value: unknown): WebviewMessage | null {
  const result = messageSchema.safeParse(value);
  return result.success ? (result.data as WebviewMessage) : null;
}
