import { describe, expect, it } from 'vitest';
import { type FilePatch, parsePatch } from '../../src/core/git/patch';
import type { PlanContext } from '../../src/core/operations/context';
import { planOperation } from '../../src/core/operations/planner';
import type { RepoState } from '../../src/shared/types';
import { context } from '../helpers/state';

const patch = parsePatch(
  ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', ' same', '-old', '+new', ''].join('\n'),
) as FilePatch;
const facts = { lines: { ok: true, patch } } as const;

function plan(
  type: 'stageLines' | 'unstageLines' | 'discardLines',
  { lines = [1, 2], diff = patch.id, state = {}, extra = {} }: { lines?: number[]; diff?: string; state?: Partial<RepoState>; extra?: Partial<PlanContext> } = {},
) {
  return planOperation({ type, path: 'a.txt', diff, lines }, context(state, { ...facts, ...extra }));
}
function accepted(...args: Parameters<typeof plan>) {
  const planned = plan(...args);
  if (!planned.ok) throw new Error(`Refused: ${planned.problem}`);
  return planned.operation;
}

describe('working on single lines', () => {
  it.each([
    ['stageLines', 'git apply --whitespace=nowarn --cached -', 'routine', false],
    ['unstageLines', 'git apply --whitespace=nowarn --cached --reverse -', 'routine', false],
    ['discardLines', 'git apply --whitespace=nowarn --reverse -', 'danger', true],
  ] as const)('%s runs one command, and only discarding is dangerous', (type, command, risk, undo) => {
    const { plan: shown } = accepted(type);
    expect(shown.steps.map((step) => step.command)).toEqual([command]);
    expect(shown).toMatchObject({ risk, warnings: [], undo: { available: undo } });
    expect(shown.patch).toContain('-old\n+new\n');
  });

  it('counts one line as one', () => {
    expect(accepted('stageLines', { lines: [2] }).plan.title).toBe('Stage 1 line');
  });

  it('doesn’t promise undo for a file that restore points leave out', () => {
    const { plan: shown } = accepted('discardLines', { extra: { unrecoverable: ['a.txt'] } });
    expect(shown.undo).toEqual({ available: false, note: 'You can’t undo this.' });
    expect(shown.warnings).toEqual([expect.stringContaining('larger than the restore point limit')]);
  });

  it('doesn’t promise undo while something is in progress', () => {
    const { plan: shown } = accepted('discardLines', { state: { inProgress: 'merge' } });
    expect(shown.undo).toEqual({ available: false, note: 'Undo isn’t available during a merge.' });
  });

  it.each([
    ['a file without changes', { extra: { lines: { ok: false, reason: null } } }, /no changes in this file/],
    ['a file without lines', { extra: { lines: { ok: false, reason: 'Not text.' } } }, /Not text/],
    ['lines from an older version of the file', { diff: 'older' }, /changed since you chose/],
    ['no lines', { lines: [] }, /at least one line/],
    ['lines that didn’t change, or don’t exist', { lines: [0, 99] }, /at least one line/],
  ] as const)('refuses %s', (_, options, message) => {
    const planned = plan('discardLines', options as Parameters<typeof plan>[1]);
    expect(planned.ok ? null : planned.problem).toMatch(message);
  });
});
