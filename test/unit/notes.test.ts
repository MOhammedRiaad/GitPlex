import { describe, expect, it } from 'vitest';
import { isNotesRef, tidyNote } from '../../src/core/git/notes';
import type { PlanContext } from '../../src/core/operations/context';
import { type PlannableRequest, planOperation } from '../../src/core/operations/planner';
import type { RepoState } from '../../src/shared/types';
import { commit, context, OID } from '../helpers/state';

const target = { ...commit({ oid: OID('c'), subject: 'Release' }), inHead: true, containsHead: false };
const facts = (notes: Partial<NonNullable<PlanContext['notes']>> = {}): Partial<PlanContext> => ({
  target,
  notes: { ref: 'refs/notes/commits', note: null, any: true, ...notes },
});
const planned = (request: PlannableRequest, known = facts(), state: Partial<RepoState> = {}) => {
  const result = planOperation(request, context(state, known));
  if (!result.ok) throw new Error(result.problem);
  return result.operation;
};
const problem = (request: PlannableRequest, known = facts(), state: Partial<RepoState> = {}) => {
  const result = planOperation(request, context(state, known));
  return result.ok ? null : result.problem;
};
const set = (text: string): PlannableRequest => ({ type: 'setNote', commit: OID('c'), text });

describe('tidying a note', () => {
  it('stores it the way Git does', () => {
    expect(tidyNote('\n\n  a  \n\n\n\n# b\t\r\n\n')).toBe('  a\n\n# b\n');
    expect(tidyNote(' \n\t\n')).toBe('');
  });

  it('only allows refs below refs/notes', () => {
    expect(isNotesRef('refs/notes/commits')).toBe(true);
    expect(isNotesRef('refs/notes/ünï/x-y')).toBe(true);
    for (const ref of ['refs/heads/main', 'commits', 'refs/notes/', 'refs/notes/a b', 'refs/notes/a..b', 'refs/notes/a:b', '-refs/notes/a']) {
      expect(isNotesRef(ref), ref).toBe(false);
    }
  });
});

describe('writing a note', () => {
  it('shows the command that runs, and gives Git the text on standard input', () => {
    const add = planned(set('hello'));
    expect(add.plan.title).toBe('Add a note');
    expect(add.plan.steps.map((step) => step.command)).toEqual([`git notes add -f -F - ${OID('c')}`]);
    expect(add.input?.toString()).toBe('hello\n');
    expect(planned(set('new'), facts({ note: 'old\n' })).plan.title).toBe('Change the note');
    const remove = planned(set(' '), facts({ note: 'old\n' }));
    expect(remove.plan.steps.map((step) => step.command)).toEqual([`git notes remove ${OID('c')}`]);
    expect(remove.input).toBeUndefined();
  });

  it('tells different texts apart, so that another one needs another preview', () => {
    expect(planned(set('a')).plan.fingerprint).not.toBe(planned(set('b')).plan.fingerprint);
  });

  it('says honestly when undo can’t help', () => {
    expect(planned(set('a')).plan.undo.available).toBe(true);
    expect(planned(set('a'), facts(), { conflicted: [{ path: 'a', kind: 'conflicted' }] }).plan.undo.available).toBe(false);
  });

  it('refuses another place for notes, and what changes nothing', () => {
    expect(problem(set('a'), facts({ ref: 'refs/heads/x' }))).toContain('isn’t below refs/notes/');
    expect(problem(set(''))).toBe('This commit has no note.');
    expect(problem(set('a'), facts({ note: 'a\n' }))).toBe('That’s the note it has already.');
    expect(problem(set('a'), {})).toBe('That commit wasn’t found.');
  });
});

describe('sharing notes', () => {
  it('uses the ref that Git is set to', () => {
    const known = facts({ ref: 'refs/notes/review' });
    expect(planned({ type: 'pushNotes', remote: 'origin' }, known).plan.steps[0]!.command).toBe(
      'git push origin refs/notes/review:refs/notes/review',
    );
    expect(planned({ type: 'getNotes', remote: 'origin' }, known).plan.steps[1]!.command).toBe(
      'git notes merge -s union refs/worktree/gitplex-notes/incoming',
    );
  });

  it('refuses a remote that starts with a dash, or isn’t there', () => {
    for (const type of ['pushNotes', 'getNotes'] as const) {
      expect(problem({ type, remote: '-x' }, facts(), { remotes: ['-x'] })).toContain('starts with a dash');
      expect(problem({ type, remote: 'other' })).toBe('There’s no remote named “other”.');
      expect(problem({ type, remote: 'origin' }, facts({ ref: 'refs/heads/x' }))).toContain('isn’t below refs/notes/');
    }
  });

  it('can be sent but not received while looking for a broken commit', () => {
    const bisect = { bisect: {} as RepoState['bisect'] };
    expect(problem({ type: 'pushNotes', remote: 'origin' }, facts(), bisect)).toBeNull();
    expect(problem({ type: 'getNotes', remote: 'origin' }, facts(), bisect)).not.toBeNull();
  });
});
