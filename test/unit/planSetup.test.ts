import { describe, expect, it } from 'vitest';
import type { SubmoduleFacts } from '../../src/core/git/submodules';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import { hookScript } from '../../src/core/operations/planHooks';
import type { FolderChoice, SigningFacts } from '../../src/core/operations/setupContext';
import { folderFromAddress } from '../../src/core/operations/planSubmodules';
import type { Hooks, LargeFiles, RepoState } from '../../src/shared/types';
import { commit, context, OID } from '../helpers/state';

const planned = (request: PlannableRequest, facts: Partial<PlanContext> = {}, state: Partial<RepoState> = {}) => {
  const result = planOperation(request, context(state, facts));
  return result.ok ? { ...result.operation, ...result.operation.plan } : result;
};
const commands = (request: PlannableRequest, facts: Partial<PlanContext> = {}, state: Partial<RepoState> = {}) => {
  const result = planned(request, facts, state);
  if (!('steps' in result)) throw new Error(result.problem);
  return result.steps.map((step) => step.args.join(' '));
};
const problem = (request: PlannableRequest, facts: Partial<PlanContext> = {}, state: Partial<RepoState> = {}) => {
  const result = planned(request, facts, state);
  return 'problem' in result ? result.problem : null;
};
const edited = (path: string) => ({ path, kind: 'modified' as const });

const module = (overrides: Partial<SubmoduleFacts> = {}): SubmoduleFacts => ({
  path: 'lib',
  url: 'https://example.com/lib.git',
  status: 'recorded',
  branch: null,
  changes: 0,
  addressChanged: false,
  orphans: { items: [], total: 0 },
  ignored: [],
  inProgress: null,
  ...overrides,
});

describe('submodules', () => {
  const update = (latest = false, ...paths: string[]) => ({ type: 'updateSubmodules' as const, paths: paths.length ? paths : ['lib'], latest });

  it('download only what’s missing or at another version', () => {
    const submodules = [module({ status: 'missing' }), module({ path: 'b' }), module({ path: 'c', status: 'different' })];
    expect(commands(update(false, 'lib', 'b', 'c'), { submodules })).toEqual(['submodule update --init --checkout --recursive -- lib c']);
    expect(commands(update(true, 'b'), { submodules })).toEqual(['submodule update --init --checkout --remote -- b']);
    expect(commands(update(true, 'lib', 'b'), { submodules })).toEqual([
      'submodule update --init --checkout -- lib',
      'submodule update --init --checkout --remote -- lib b',
    ]);
    expect(planned(update(), { submodules })).toMatchObject({ confirmLabel: 'Download', undo: { available: false }, restorePoint: false });
    expect(problem(update(false, 'b'), { submodules })).toContain('already');
    expect(problem(update(false, 'gone'), { submodules })).toContain('isn’t part');
  });

  it('with names like patterns are taken literally', () => {
    const submodules = [module({ path: '[a]', status: 'missing', addressChanged: true }), module({ path: ':b', status: 'different' })];
    expect(commands(update(false, '[a]', ':b'), { submodules })).toEqual([
      'submodule sync --recursive -- :(literal)[a]',
      'submodule update --init --checkout --recursive -- :(literal)[a] :(literal):b',
    ]);
    expect(commands({ type: 'removeSubmodule', path: ':b' }, { submodules })).toEqual([
      'submodule deinit --force -- :(literal):b',
      'rm --quiet --force -- :(literal):b',
    ]);
  });

  it('that are being worked on stay as they are', () => {
    for (const facts of [{ changes: 1 }, { inProgress: 'merge' as const }]) {
      const submodules = [module({ status: 'different', ...facts })];
      expect(problem(update(), { submodules })).toContain('lib');
      expect(problem({ type: 'removeSubmodule', path: 'lib' }, { submodules })).toContain('lib');
    }
  });

  it('warn about commits that would be left behind', () => {
    const orphans = { items: [commit()], total: 2 };
    const submodules = [module({ status: 'different', orphans })];
    const expected = { risk: 'caution', warnings: [expect.stringContaining('2 commits')], commits: { total: 2 } };
    expect(planned(update(), { submodules })).toMatchObject(expected);
    expect(planned({ type: 'removeSubmodule', path: 'lib' }, { submodules })).toMatchObject(expected);
  });

  it.each([
    ['https://example.com/team/lib.git', 'lib'],
    ['git@example.com:lib.git', 'lib'],
    ['../lib/', 'lib'],
    ['C:\\work\\lib\\.git', 'lib'],
    ['', ''],
  ])('get their folder from the address %j', (url, folder) => {
    expect(folderFromAddress(url)).toBe(folder);
  });

  it('get added in a folder inside the project', () => {
    const add = (url: string, folder = '') => ({ type: 'addSubmodule' as const, url, folder });
    expect(commands(add(' https://example.com/lib.git '))).toEqual(['submodule add -- https://example.com/lib.git lib']);
    expect(commands(add('https://example.com/lib.git', './libs\\x/'))).toEqual(['submodule add -- https://example.com/lib.git libs/x']);
    expect(problem(add(''))).toContain('address');
    expect(problem(add('--upload-pack=x'))).toContain('address');
    for (const folder of ['libs/con', 'nul.txt', 'libs/x.', '.git/x', '../x', 'C:/x', '-x', 'a?b']) {
      expect(problem(add('https://a/b', folder))).toMatch(/folder/i);
    }
    expect(problem(add('ext::sh -c id'))).toContain('kind of address');
    expect(problem(add('helper_x::foo'))).toContain('kind of address');
    expect(problem(add('https://a/b'), { newPath: { exists: true } })).toContain('already');
    expect(problem(add('https://a/lib'), { submodules: [module()] })).toContain('already');
    expect(problem(add('https://a/b'), {}, { head: { branch: 'main', oid: null, upstream: null, ahead: 0, behind: 0, upstreamGone: false } })).toContain('first commit');
    for (const folder of ['/x', 'C:/x', '../x', 'a/../../x', 'a//b', '.git/x', 'a/.GIT', '-x', 'a:b', 'a\nb', '.']) {
      expect(problem(add('https://a/b', folder)), folder).not.toBeNull();
    }
  });

  it('get removed together with their address', () => {
    const remove = { type: 'removeSubmodule' as const, path: 'lib' };
    const state = { staged: [{ path: 'lib', kind: 'added' as const, submodule: true }] };
    expect(commands(remove, { submodules: [module()] })).toEqual(['submodule deinit -- lib', 'rm --quiet -- lib']);
    expect(commands(remove, { submodules: [module({ status: 'missing' })] })).toEqual(['rm --quiet -- lib']);
    expect(commands(remove, { submodules: [module()] }, state)).toEqual(['submodule deinit --force -- lib', 'rm --quiet --force -- lib']);
    expect(planned(remove, { submodules: [module({ ignored: ['.env'] })] })).toMatchObject({ risk: 'danger', files: { paths: ['.env'] } });
    expect(problem(remove)).toContain('isn’t part');
    expect(problem(remove, { submodules: [module()] }, { unstaged: [edited('.gitmodules')] })).toContain('.gitmodules');
  });
});

describe('showing folders', () => {
  const facts = (overrides: Partial<FolderChoice> = {}): Partial<PlanContext> => ({
    folders: { active: false, ownPatterns: false, chosen: [], available: ['app', 'docs'], all: ['app', 'app/x', 'docs'], ignored: [], ...overrides },
  });
  const show = (...folders: string[]) => ({ type: 'showFolders' as const, folders });

  it('uses one command, or two with an old Git', () => {
    expect(commands(show('docs', 'app/x', 'gone'), facts())).toEqual(['sparse-checkout set --cone app/x docs']);
    expect(commands(show('app'), { ...facts(), gitVersion: [2, 34, 0] })).toEqual(['sparse-checkout init --cone', 'sparse-checkout set app']);
    expect(commands(show('app'), { ...facts({ active: true }), gitVersion: [2, 25, 0] })).toEqual(['sparse-checkout set app']);
  });

  it('refuses choices that make no sense', () => {
    expect(problem(show('gone'), facts())).toContain('at least one');
    expect(problem(show('app', 'app/x'), facts({ active: true, chosen: ['app'] }))).toContain('already');
    expect(problem(show('app'), facts({ ownPatterns: true }))).toContain('by hand');
    expect(problem(show('app'))).toContain('no folders');
    const all = Array.from({ length: 201 }, (_, index) => `f${index}`);
    expect(problem(show(...all), facts({ all }))).toContain('200');
  });

  it('warns about ignored files, and mentions changed ones that stay', () => {
    const state = { unstaged: [edited('docs/a'), edited('app/b'), edited('top')] };
    expect(planned(show('app'), facts({ ignored: ['docs/.env'] }), state)).toMatchObject({
      risk: 'danger',
      files: { paths: ['docs/.env'] },
      warnings: [expect.stringContaining('Nothing can bring them back'), expect.stringMatching(/1 file.*It stays/)],
    });
    expect(planned(show('app'), facts())).toMatchObject({ risk: 'safe', warnings: [] });
  });

  it('shows everything again', () => {
    expect(commands({ type: 'showAllFolders' }, {}, { sparse: true })).toEqual(['sparse-checkout disable']);
    expect(problem({ type: 'showAllFolders' })).toContain('already');
  });

  it('makes staging, discarding and resolving reach files that aren’t shown', () => {
    const state = { sparse: true, unstaged: [edited('docs/a')] };
    const stage = { type: 'stage' as const, paths: ['docs/a'] };
    expect(commands(stage, {}, state)[0]).toContain('--sparse');
    expect(commands(stage, { gitVersion: [2, 33, 0] }, state)[0]).not.toContain('--sparse');
    expect(commands(stage, {}, { ...state, sparse: false })[0]).not.toContain('--sparse');
  });
});

describe('large files', () => {
  const lfs = (overrides: Partial<LargeFiles> = {}): Partial<PlanContext> => ({
    largeFiles: { version: '3.8.1', patterns: ['*.psd'], files: 2, placeholders: 0, uploads: 'ready', ...overrides },
  });
  const track = (pattern: string) => ({ type: 'trackLargeFiles' as const, pattern });
  const untrack = (pattern: string) => ({ type: 'untrackLargeFiles' as const, pattern });

  it('get a pattern, and Git LFS gets set up when it isn’t', () => {
    const steps = ['lfs track -- *.mp4', 'add -- .gitattributes'];
    expect(commands(track(' *.mp4 '), lfs())).toEqual(steps);
    expect(commands(track('./*.mp4'), lfs({ uploads: 'missing' }))).toEqual(['lfs install --local', ...steps]);
    expect(planned(track('*.mp4'), { ...lfs(), matching: ['a.mp4'] })).toMatchObject({
      files: { paths: ['a.mp4'] },
      summary: expect.stringContaining('1 file that you already committed shows up as changed'),
    });
  });

  it('refuse patterns that would break the project', () => {
    for (const pattern of ['', '*', '**', '**/*', '*.*', '.gitattributes', 'a/.gitignore', '!a', '-a', '#a', 'a\\b', 'a"b', 'a\nb']) {
      expect(problem(track(pattern), lfs()), pattern).not.toBeNull();
    }
    expect(problem(track('*.psd'), lfs())).toContain('already');
  });

  it('need Git LFS, and its place before each push', () => {
    for (const request of [track('*.a'), untrack('*.psd'), { type: 'downloadLargeFiles' as const }]) {
      expect(problem(request, lfs({ version: null }))).toContain('installed');
      expect(problem(request)).toContain('installed');
    }
    expect(problem(track('*.a'), lfs({ uploads: 'blocked' }))).toContain('check');
  });

  it('don’t mix with your own edits to .gitattributes', () => {
    const state = { unstaged: [edited('.gitattributes')] };
    expect(problem(track('*.a'), lfs(), state)).toContain('.gitattributes');
    expect(problem(untrack('*.psd'), lfs(), state)).toContain('.gitattributes');
  });

  it('go back into the history when you say so', () => {
    expect(commands(untrack('*.psd'), lfs())).toEqual(['lfs untrack *.psd', 'add -- .gitattributes']);
    expect(problem(untrack('*.a'), lfs())).toContain('doesn’t store');
    expect(problem(untrack('a\\b'), lfs({ patterns: ['a\\b'] }))).toContain('can’t');
  });

  it('get downloaded when only a placeholder is there', () => {
    const download = { type: 'downloadLargeFiles' as const };
    expect(commands(download, lfs({ placeholders: 2, uploads: 'missing' }))).toEqual(['lfs install --local', 'lfs pull']);
    expect(planned(download, lfs({ uploads: 'missing' }))).toMatchObject({ confirmLabel: 'Set up' });
    expect(problem(download, lfs())).toContain('already');
  });

  it('get a warning before they go into the history', () => {
    const facts = { huge: ['video.mp4'] };
    const expected = { risk: 'caution', files: { paths: ['video.mp4'] }, warnings: [expect.stringContaining('Git LFS')] };
    expect(planned({ type: 'stage', paths: ['video.mp4'] }, facts, { unstaged: [edited('video.mp4')] })).toMatchObject(expected);
    const all = { type: 'commit' as const, message: 'x', amend: false, all: true };
    expect(planned(all, facts, { unstaged: [edited('video.mp4')] })).toMatchObject({ ...expected, confirmLabel: 'Commit anyway' });
  });
});

describe('checks', () => {
  const hooks = (overrides: Partial<Hooks> = {}): Partial<PlanContext> => ({
    hooks: { folder: '/project/.git/hooks', shared: false, items: [], ...overrides },
  });
  const add = (command: string) => ({ type: 'addHook' as const, name: 'pre-commit' as const, command });
  const item = (overrides = {}) => ({ name: 'pre-commit', enabled: true, lfs: false, ...overrides });

  it('show the file they create, and always ask before enabling', () => {
    const plan = planned(add(' npm test '), hooks());
    expect(plan).toMatchObject({ steps: [], risk: 'caution', content: hookScript('pre-commit', 'npm test'), hook: { name: 'pre-commit' } });
    expect(hookScript('pre-push', 'npm test')).toMatch(/^#!\/bin\/sh\n# Runs before each push\..*\nnpm test\n$/);
  });

  it('refuse what wouldn’t work', () => {
    expect(problem(add(''), hooks())).toContain('command');
    expect(problem(add('a\nb'), hooks())).toContain('one line');
    expect(problem(add('a'), hooks({ shared: true }))).toContain('/project/.git/hooks');
    expect(problem(add('a'), hooks({ items: [item({ enabled: false })] }))).toContain('already');
    expect(problem(add('a'))).not.toBeNull();
  });

  it('turn on and off, except the one Git LFS needs', () => {
    const toggle = (enabled: boolean) => ({ type: 'toggleHook' as const, name: 'pre-commit', enabled });
    expect(planned(toggle(false), hooks({ items: [item()] }))).toMatchObject({ hook: { name: 'pre-commit', enabled: false }, risk: 'routine' });
    expect(planned(toggle(true), { ...hooks({ items: [item({ enabled: false, lfs: true })] }), hookContent: '#!/bin/sh\necho hi\n' })).toMatchObject({
      hook: { enabled: true },
      risk: 'caution',
      content: '#!/bin/sh\necho hi\n',
    });
    expect(problem(toggle(false), hooks({ items: [item({ lfs: true })] }))).toContain('LFS');
    expect(problem(toggle(true), hooks({ items: [item()] }))).toContain('already on');
    expect(problem(toggle(true), hooks())).toContain('exist');
    expect(problem(toggle(false), hooks({ items: [item()], shared: true }))).not.toBeNull();
  });

  it('can be skipped for one commit', () => {
    const request = { type: 'commit' as const, message: 'x', amend: false, all: false, skipHooks: true };
    const state = { staged: [edited('a')] };
    expect(commands(request, {}, state)).toEqual(['commit --no-verify --message x']);
    expect(commands({ ...request, skipHooks: false }, {}, state)).toEqual(['commit --message x']);
  });
});

describe('signing', () => {
  const key = { format: 'ssh' as const, key: '/home/ada/.ssh/id.pub', label: 'id' };
  const signing = (overrides: Partial<SigningFacts> = {}): Partial<PlanContext> => ({
    signing: { enabled: false, key: null, keys: [key], ssh: true, local: [], ...overrides },
  });
  const start = { type: 'startSigning' as const, format: key.format, key: key.key, everywhere: false };

  it('tries the key before anything changes', () => {
    expect(commands(start, signing())).toEqual([
      `-c gpg.format=ssh -c user.signingKey=${key.key} commit-tree -S -m Signing test HEAD^{tree}`,
      'config --local gpg.format ssh',
      `config --local user.signingKey ${key.key}`,
      'config --local commit.gpgSign true',
    ]);
    const empty = { head: { branch: 'main', oid: null, upstream: null, ahead: 0, behind: 0, upstreamGone: false } };
    expect(commands(start, signing(), empty)).toHaveLength(3);
  });

  it('removes what would win over a setting for all projects', () => {
    const steps = commands({ ...start, everywhere: true }, signing({ local: ['commit.gpgSign'] }));
    expect(steps.slice(1)).toEqual([
      'config --global gpg.format ssh',
      `config --global user.signingKey ${key.key}`,
      'config --global commit.gpgSign true',
      'config --local --unset-all commit.gpgSign',
    ]);
  });

  it('only takes keys that were found, in their own format', () => {
    expect(problem({ ...start, key: OID('a') }, signing())).toContain('isn’t on this computer');
    expect(problem({ ...start, format: 'openpgp' }, signing())).toContain('isn’t on this computer');
    expect(problem(start)).toContain('isn’t on this computer');
  });

  it('stops for this project', () => {
    expect(commands({ type: 'stopSigning' }, signing({ enabled: true }))).toEqual(['config --local commit.gpgSign false']);
    expect(problem({ type: 'stopSigning' }, signing())).toContain('aren’t signed');
  });

  it('and checks can change while something is in progress', () => {
    expect(problem(start, signing(), { inProgress: 'merge' })).toBeNull();
    expect(problem({ type: 'stopSigning' }, signing({ enabled: true }), { inProgress: 'rebase' })).toBeNull();
    expect(problem({ type: 'showAllFolders' }, {}, { inProgress: 'merge', sparse: true })).not.toBeNull();
  });
});
