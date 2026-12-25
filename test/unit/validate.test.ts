import { describe, expect, it } from 'vitest';
import { operationSchema, parseWebviewMessage } from '../../src/host/validate';
import type { OperationRequest } from '../../src/shared/types';
import { OID } from '../helpers/state';

const message = (method: string, params: unknown) => ({ kind: 'request', id: 1, method, params });

describe('operation messages', () => {
  const valid: OperationRequest[] = [
    { type: 'stage', paths: ['a b.txt', '-dash', 'dir/ü.txt', '..hidden'] },
    { type: 'unstage', paths: ['a'] },
    { type: 'discard', paths: ['a'] },
    { type: 'stageLines', path: 'a', diff: '0123456789abcdef', lines: [0, 5] },
    { type: 'unstageLines', path: 'a', diff: '0123456789abcdef', lines: [1] },
    { type: 'discardLines', path: 'a', diff: '0123456789abcdef', lines: [1] },
    { type: 'bisectStart', good: '' },
    { type: 'bisectMark', answer: 'skip' },
    { type: 'bisectReset' },
    { type: 'addWorktree', branch: 'a', create: true, folder: '' },
    { type: 'removeWorktree', path: 'C:/a b' },
    { type: 'commit', message: '', amend: true, all: false },
    { type: 'commit', message: 'x', amend: false, all: false, skipHooks: true },
    { type: 'updateSubmodules', paths: ['libs/a'], latest: true },
    { type: 'addSubmodule', url: 'https://example.com/a.git', folder: '' },
    { type: 'removeSubmodule', path: 'libs/a' },
    { type: 'showFolders', folders: ['app', 'docs/img'] },
    { type: 'showAllFolders' },
    { type: 'trackLargeFiles', pattern: '*.psd' },
    { type: 'untrackLargeFiles', pattern: '*.psd' },
    { type: 'downloadLargeFiles' },
    { type: 'addHook', name: 'pre-commit', command: 'npm test' },
    { type: 'toggleHook', name: 'commit-msg', enabled: false },
    { type: 'startSigning', format: 'ssh', key: 'C:/Users/ada/.ssh/id.pub', everywhere: true },
    { type: 'stopSigning' },
    { type: 'uncommit' },
    { type: 'createBranch', name: '', checkout: true },
    { type: 'createBranch', name: 'x', startPoint: OID('a'), checkout: false },
    { type: 'switchBranch', branch: 'a/b' },
    { type: 'trackBranch', remoteBranch: 'origin/a' },
    { type: 'checkoutCommit', commit: OID('a') },
    { type: 'renameBranch', from: 'a', to: '' },
    { type: 'deleteBranch', branch: 'a', force: false },
    { type: 'merge', source: 'a', strategy: 'squash' },
    { type: 'revert', commit: 'a'.repeat(64) },
    { type: 'cherryPick', commit: OID('a') },
    { type: 'rebase', base: null, items: [{ commit: OID('a'), action: 'reword', message: 'New' }] },
    { type: 'rebase', base: OID('b'), items: [{ commit: OID('a'), action: 'drop' }] },
    { type: 'stash', message: '', untracked: true },
    { type: 'applyStash', stash: OID('a'), keep: true },
    { type: 'dropStash', stash: OID('a') },
    { type: 'resolve', paths: ['a'], side: 'theirs' },
    { type: 'restoreFiles', entry: '000001700000000', paths: ['a'] },
    { type: 'fetch', prune: true },
    { type: 'pull', strategy: 'rebase' },
    { type: 'push', force: false, remote: 'origin' },
    { type: 'continue' },
    { type: 'skip' },
    { type: 'abort' },
    { type: 'undo' },
    { type: 'redo' },
  ];
  it.each(valid)('accepts $type', (operation) => {
    expect(parseWebviewMessage(message('plan', { operation }))).not.toBeNull();
  });

  it.each([
    ['a stash by position', { type: 'dropStash', stash: 'stash@{0}' }],
    ['a rebase onto a name', { type: 'rebase', base: '--exec=x', items: [{ commit: OID('a'), action: 'pick' }] }],
    ['a rebase that runs commands', { type: 'rebase', base: null, items: [{ commit: OID('a'), action: 'exec' }] }],
    ['a line break in a rebase', { type: 'rebase', base: null, items: [{ commit: `${OID('a')}\nexec x`, action: 'pick' }] }],
    ['a rebase without commits', { type: 'rebase', base: null, items: [] }],
    ['a submodule outside', { type: 'removeSubmodule', path: '../a' }],
    ['a folder outside', { type: 'showFolders', folders: ['/etc'] }],
    ['a check at another moment', { type: 'addHook', name: 'fsmonitor-watchman', command: 'x' }],
    ['a check outside its folder', { type: 'toggleHook', name: '../../config', enabled: true }],
    ['another kind of key', { type: 'startSigning', format: 'x509', key: 'a', everywhere: false }],
    ['an unknown side', { type: 'resolve', paths: ['a'], side: 'both' }],
    ['files from outside in a recovery', { type: 'restoreFiles', entry: '1', paths: ['../a'] }],
    ['a path as a recovery entry', { type: 'restoreFiles', entry: '../heads/main', paths: ['a'] }],
    ['lines without a diff', { type: 'stageLines', path: 'a', lines: [1] }],
    ['a negative line', { type: 'stageLines', path: 'a', diff: '0123456789abcdef', lines: [-1] }],
    ['no lines', { type: 'discardLines', path: 'a', diff: '0123456789abcdef', lines: [] }],
    ['lines of a file outside', { type: 'discardLines', path: '../a', diff: '0123456789abcdef', lines: [1] }],
    ['an unknown answer', { type: 'bisectMark', answer: 'run' }],
    ['an unknown type', { type: 'exec', command: 'x' }],
    ['no files', { type: 'stage', paths: [] }],
    ['a path outside the repository', { type: 'discard', paths: ['../secret'] }],
    ['a hidden way outside', { type: 'discard', paths: ['a\\..\\..\\secret'] }],
    ['an absolute path', { type: 'discard', paths: ['/etc/passwd'] }],
    ['a drive path', { type: 'discard', paths: ['C:\\x'] }],
    ['an option instead of a branch', { type: 'switchBranch', branch: '--orphan' }],
    ['an option instead of a remote', { type: 'push', force: false, remote: '--mirror' }],
    ['an option instead of a source', { type: 'merge', source: '-X', strategy: 'auto' }],
    ['a branch instead of an ID', { type: 'revert', commit: 'main' }],
    ['an unknown strategy', { type: 'pull', strategy: 'octopus' }],
    ['extra fields', { type: 'undo', force: true }],
  ])('refuses %s', (_name, operation) => {
    expect(operationSchema.safeParse(operation).success).toBe(false);
  });
});

describe('other messages', () => {
  it.each([
    ['getState', {}],
    ['getLog', { limit: 300 }],
    ['getCommit', { oid: OID('b') }],
    ['execute', { operation: { type: 'undo' }, fingerprint: 'x' }],
    ['openDiff', { path: 'a', side: 'staged' }],
    ['openGraph', {}],
    ['openGraph', { target: { commit: OID('b') } }],
    ['openGraph', { target: { file: 'dir/a.ts' } }],
    ['openLines', { path: 'a', side: 'staged' }],
    ['getFileDiff', { path: 'a', side: 'unstaged' }],
    ['searchHistory', { kind: 'text', query: '--output=x' }],
    ['openWorktree', { path: '/work/a b' }],
    ['getSetup', {}],
    ['openSetup', {}],
    ['openSubmodule', { path: 'libs/a' }],
    ['openHook', { name: 'pre-commit' }],
    ['setMode', { mode: 'expert' }],
    ['showLog', {}],
  ])('accepts %s', (method, params) => {
    expect(parseWebviewMessage(message(method, params))).toEqual(message(method, params));
  });

  it.each([
    ['nothing', undefined],
    ['text', 'getState'],
    ['an unknown method', message('eval', {})],
    ['a submodule outside', message('openSubmodule', { path: '../a' })],
    ['a check outside', message('openHook', { name: '../config' })],
    ['a wrong limit', message('getLog', { limit: -1 })],
    ['an empty search', message('searchHistory', { kind: 'text', query: '' })],
    ['a search over two lines', message('searchHistory', { kind: 'message', query: 'a\nb' })],
    ['two targets', message('openGraph', { target: { commit: OID('b'), file: 'a' } })],
    ['lines of a file outside', message('getFileDiff', { path: '../a', side: 'staged' })],
    ['a wrong mode', message('setMode', { mode: 'god' })],
    ['a missing id', { kind: 'request', method: 'getState', params: {} }],
  ])('refuses %s', (_name, value) => {
    expect(parseWebviewMessage(value)).toBeNull();
  });
});
