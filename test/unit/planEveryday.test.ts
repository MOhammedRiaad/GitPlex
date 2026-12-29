import { describe, expect, it } from 'vitest';
import { withFirstLine } from '../../src/core/git/attributes';
import type { LineEndingFacts } from '../../src/core/git/lineEndings';
import type { NamedFacts } from '../../src/core/git/renaming';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import type { BisectState, FileChange, RepoState } from '../../src/shared/types';
import { commit, context, local, OID } from '../helpers/state';

const plan = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  if (!result.ok) throw new Error(result.problem);
  return { ...result.operation.plan, ...result.operation, commands: result.operation.plan.steps.map((step) => step.command) };
};
const problem = (request: PlannableRequest, state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}) => {
  const result = planOperation(request, context(state, facts));
  return result.ok ? null : `${result.problem} ${result.suggestion ?? ''}`.trim();
};
const file = (path: string, kind: FileChange['kind'] = 'modified'): FileChange => ({ path, kind });

describe('fixing line endings', () => {
  const request = { type: 'fixLineEndings' as const };
  const facts = (overrides: Partial<LineEndingFacts> = {}) => ({
    lineEndings: { content: null, unusable: false, affected: ['a.txt'], edited: [], rule: null, strict: false, ...overrides },
  });

  it('writes the rule and stages everything again', () => {
    const { commands, writes, risk, files } = plan(request, {}, facts());
    expect(commands).toEqual(['git add -- .gitattributes', 'git add --renormalize .']);
    expect(writes).toEqual({ path: '.gitattributes', content: Buffer.from('* text=auto\n') });
    expect([risk, files?.paths]).toEqual(['caution', ['a.txt']]);
  });

  it('leaves a rule that’s there alone', () => {
    const { commands, writes } = plan(request, {}, facts({ rule: 'text', content: Buffer.from('* text\n') }));
    expect(commands).toEqual(['git add --renormalize .']);
    expect(writes).toBeUndefined();
  });

  it('goes around a setting that would stop it', () => {
    expect(plan(request, {}, facts({ strict: true })).commands).toEqual(['git -c core.safecrlf=false add -- .gitattributes', 'git -c core.safecrlf=false add --renormalize .']);
  });

  it('works on files that only look changed, and refuses when others are', () => {
    const state = { unstaged: [file('a.txt'), file('new.txt', 'untracked')] };
    expect(problem(request, state, facts())).toBeNull();
    expect(problem(request, state, facts({ rule: 'text', affected: [] }))).toBeNull();
    expect(problem(request, state, facts({ edited: ['a.txt'] }))).toContain('other changes in “a.txt”');
    expect(problem(request, { unstaged: [file('a', 'deleted'), file('b', 'deleted')] }, facts())).toContain('other changes in 2 files');
    expect(problem(request, { staged: [file('a.txt')] }, facts())).toContain('staged changes');
    expect(problem(request, { conflicted: [file('a.txt', 'conflicted')] }, facts())).toContain('conflicts');
  });

  it.each([
    ['nothing to do', {}, facts({ rule: 'text', affected: [] }), 'already has the same'],
    ['a rule against it', {}, facts({ rule: 'binary' }), 'leave all line endings alone'],
    ['a file it can’t change', {}, facts({ unusable: true }), 'can’t add a line'],
    ['hidden folders', { sparse: true }, facts(), 'Show all folders'],
    ['no commits', {}, {}, 'no commits yet'],
  ] as const)('refuses with %s', (_, state, known, text) => {
    expect(problem(request, state, known)).toContain(text);
  });

  it('puts the rule first, after a mark that some editors write', () => {
    expect(withFirstLine(Buffer.from('a\r\n'), 'x').toString()).toBe('x\r\na\r\n');
    expect(withFirstLine(Buffer.from('\ufeffa\n'), 'x').toString()).toBe('\ufeffx\na\n');
  });
});

describe('renaming', () => {
  const named = (overrides: Partial<NamedFacts> = {}): { named: NamedFacts } => ({
    named: { path: 'src/a.ts', folder: false, tracked: [{ path: 'src/a.ts', mode: '100644' }], nested: false, ignored: [], target: { taken: false, missing: null }, ...overrides },
  });
  const folder = { path: 'src', folder: true };
  const rename = (to: string) => ({ type: 'renameFile' as const, path: 'src/a.ts', to });

  it('says whether it renames or moves', () => {
    expect(plan(rename('src/b.ts'), {}, named())).toMatchObject({ title: 'Rename a file', confirmLabel: 'Rename', commands: ['git mv -- src/a.ts src/b.ts'] });
    expect(plan(rename('lib/a.ts'), {}, named())).toMatchObject({ title: 'Move a file', confirmLabel: 'Move' });
    expect(plan(rename('.\\lib\\a.ts'), {}, named()).commands).toEqual(['git mv -- src/a.ts lib/a.ts']);
  });

  it('takes a detour for a folder when only upper and lower case change', () => {
    expect(plan(rename('Src'), {}, named(folder)).commands).toEqual(['git mv -- src Src.gitplex-renaming', 'git mv -- Src.gitplex-renaming Src']);
    expect(plan(rename('src/A.ts'), {}, named())).toMatchObject({ commands: ['git mv -- src/a.ts src/A.ts'], summary: expect.stringContaining('Linux doesn’t') });
  });

  it.each([
    ['conflicts', { conflicted: [file('src/a.ts', 'conflicted')] }, {}, 'still has conflicts'],
    ['a deleted file', { unstaged: [file('src/a.ts', 'deleted')] }, {}, 'is deleted'],
    ['a folder with a deleted file', { unstaged: [file('src/a.ts', 'deleted')] }, folder, 'Some files in “src” are deleted'],
    ['a repository inside', {}, { nested: true }, 'repository of its own'],
    ['a name that’s taken', {}, { target: { taken: true, missing: null } }, 'already exists'],
    ['a folder that isn’t there', {}, { target: { taken: false, missing: 'x' } }, 'no folder “x”'],
    ['a new file', {}, { tracked: [] }, 'doesn’t track'],
  ] as const)('refuses %s', (_, state, known, text) => {
    expect(problem(rename('b.ts'), state as Partial<RepoState>, named(known as Partial<NamedFacts>))).toContain(text);
  });

  it('refuses a folder into itself, and names that aren’t paths', () => {
    expect(problem(rename('src/x'), {}, named(folder))).toContain('into itself');
    expect(problem(rename('../x'), {}, named())).toContain('from the top');
    expect(problem(rename('b.ts'))).toBe('Choose a file first.');
  });

  it('marks a file, and refuses what’s already so', () => {
    const mark = (runnable: boolean) => ({ type: 'setRunnable' as const, path: 'src/a.ts', runnable });
    expect(plan(mark(true), {}, named())).toMatchObject({ commands: ['git update-index --chmod=+x -- src/a.ts'], marks: { path: 'src/a.ts', runnable: true }, warnings: [] });
    expect(problem(mark(false), {}, named())).toContain('isn’t marked');
    const program = named({ tracked: [{ path: 'src/a.ts', mode: '100755' }] });
    expect(plan(mark(false), {}, program).commands).toEqual(['git update-index --chmod=-x -- src/a.ts']);
    expect(problem(mark(true), {}, program)).toContain('already marked');
    expect(problem(mark(true), { unstaged: [file('src/a.ts', 'deleted')] }, named())).toContain('is deleted');
    expect(problem(mark(true), { conflicted: [file('src/a.ts', 'conflicted')] }, named())).toContain('conflicts');
    expect(problem(mark(true), {}, named({ tracked: [{ path: 'src/a.ts', mode: '120000' }] }))).toContain('Only files can run');
    expect(problem(mark(true))).toBe('Choose a file first.');
  });
});

describe('letting a command find it', () => {
  const bisect: BisectState = { start: 'main', terms: { bad: 'bad', good: 'good' }, bad: OID('a'), good: [OID('9')], skipped: [], current: commit(), suspects: 7, checksLeft: 3, result: null };
  const run = (command: string) => ({ type: 'bisectRun' as const, command });

  it('shows the command as Git gets it, and asks first', () => {
    expect(plan(run(' npm test '), { bisect })).toMatchObject({ commands: ["git bisect run sh -c 'npm test'"], check: 'npm test', risk: 'caution', summary: expect.stringContaining('about 3 versions') });
    expect(plan(run('npm test'), { bisect: { ...bisect, checksLeft: 1 } }).summary).toContain('the version that’s left');
  });

  it('warns about uncommitted changes', () => {
    expect(plan(run('x'), { bisect }).warnings).toHaveLength(1);
    expect(plan(run('x'), { bisect, unstaged: [file('a')] }).warnings).toHaveLength(2);
  });
});

describe('pushing up to a commit', () => {
  const upTo = { commit: commit({ oid: OID('b'), subject: 'Middle' }), newer: 2 };
  const request = { type: 'push' as const, force: false, upTo: OID('b') };
  const linked: Partial<RepoState> = { remotes: ['origin'], refs: [local('main', { oid: OID('a') })] };

  it('publishes that part and links the branch', () => {
    const { commands, summary } = plan(request, linked, { upTo });
    expect(commands).toEqual([`git push origin ${OID('b')}:refs/heads/main`, 'git branch --set-upstream-to=origin/main main']);
    expect(summary).toContain('up to “Middle”');
    expect(summary).toContain('The 2 newer commits stay');
    expect(plan(request, linked, { upTo: { ...upTo, newer: 0 } }).summary).not.toContain('stay');
  });

  it('refuses a commit that isn’t on the branch', () => {
    expect(problem(request, linked)).toContain('isn’t part of the current branch');
  });
});
