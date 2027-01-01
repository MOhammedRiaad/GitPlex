import { act, cleanup, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { OperationRequest, OperationResult, PlanResult } from '../../src/shared/types';
import { OperationsProvider, useOperations } from '../../webview/src/lib/operations';
import { commit, repoState } from '../helpers/state';
import { agreeable, FakeHost, plan, show } from './fakeHost';

let outcome: OperationResult | null | undefined;

function Start({ operation }: { operation: OperationRequest }) {
  const { start, busy } = useOperations();
  return (
    <button type="button" disabled={busy} onClick={() => void start(operation).then((result) => (outcome = result))}>
      Start
    </button>
  );
}

function setup(operation: OperationRequest, handlers: ConstructorParameters<typeof FakeHost>[0], expert = false) {
  outcome = undefined;
  const host = new FakeHost(handlers);
  const user = show(
    <OperationsProvider repo={repoState()} expert={expert}>
      <Start operation={operation} />
    </OperationsProvider>,
    host,
  );
  return { host, user, begin: () => user.click(screen.getByRole('button', { name: 'Start' })) };
}

const preview = (overrides = {}) => () => ({ ok: true as const, plan: plan(overrides), needsConfirm: true });
const button = (name: string) => screen.getByRole('button', { name });

describe('running an action', () => {
  it('runs straight away when no preview is needed', async () => {
    const { host, begin } = setup({ type: 'uncommit' }, agreeable);
    await begin();
    expect(host.sent('execute')).toEqual([{ operation: { type: 'uncommit' }, fingerprint: 'print-1' }]);
    expect(await screen.findByText('Done.')).toBeInTheDocument();
    expect(outcome).toMatchObject({ status: 'done' });
  });

  it('offers undo from the message', async () => {
    const { host, user, begin } = setup({ type: 'uncommit' }, agreeable);
    await begin();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(host.executed()).toContainEqual({ type: 'undo' }));
  });

  it('drops a message when another view ran something, because its undo would mean something else', async () => {
    const { host, begin } = setup({ type: 'uncommit' }, agreeable);
    await begin();
    await screen.findByRole('button', { name: 'Undo' });
    act(() => host.send({ kind: 'acted' }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('stays quiet about staging', async () => {
    const { host, begin } = setup({ type: 'stage', paths: ['a'] }, agreeable);
    await begin();
    await waitFor(() => expect(host.executed()).toHaveLength(1));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('says why an action isn’t possible', async () => {
    const { host, user, begin } = setup(
      { type: 'push', force: false },
      { plan: () => ({ ok: false, problem: 'Can’t push.', suggestion: 'Pull first.' }) },
    );
    await begin();
    expect(await screen.findByText('Pull first.')).toBeInTheDocument();
    expect(host.sent('execute')).toEqual([]);
    await user.click(button('Dismiss'));
    expect(screen.queryByText('Can’t push.')).not.toBeInTheDocument();
  });

  it('reports conflicts and unexpected errors', async () => {
    const first = setup({ type: 'uncommit' }, { ...agreeable, execute: () => ({ status: 'conflicts', message: 'Clash.', files: [] }) });
    await first.begin();
    expect(await screen.findByText('Clash.')).toBeInTheDocument();
  });

  it.each(['plan', 'execute'] as const)('survives an error during %s', async (method) => {
    const { begin } = setup({ type: 'uncommit' }, {
      ...agreeable,
      [method]: () => {
        throw new Error('Host broke.');
      },
    });
    await begin();
    expect(await screen.findByText('Host broke.')).toBeInTheDocument();
    expect(button('Start')).toBeEnabled();
  });

  it('is busy while it works out the plan, so a second click does nothing', async () => {
    let answer: (result: PlanResult) => void = () => undefined;
    const { host, begin } = setup({ type: 'uncommit' }, { ...agreeable, plan: () => new Promise((resolve) => (answer = resolve)) });
    await begin();
    expect(button('Start')).toBeDisabled();
    act(() => answer({ ok: true, plan: plan(), needsConfirm: false }));
    await screen.findByText('Done.');
    expect(host.executed()).toHaveLength(1);
  });

  it('never replaces a question that’s already open', async () => {
    const { host, user, begin } = setup({ type: 'uncommit' }, { ...agreeable, plan: preview() });
    await begin();
    await screen.findByRole('dialog', { name: 'Do it' });
    act(() => host.send({ kind: 'openOperation', operation: { type: 'stash', message: '', untracked: true } }));
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ type: 'uncommit' }]);
  });

  it('starts actions that the host asks for', async () => {
    const { host } = setup({ type: 'uncommit' }, agreeable);
    act(() => host.send({ kind: 'openOperation', operation: { type: 'undo' } }));
    await waitFor(() => expect(host.executed()).toEqual([{ type: 'undo' }]));
  });
});

describe('the preview', () => {
  it('marks lines that start with dashes or pluses themselves', async () => {
    const patch = 'diff --git a/a.sql b/a.sql\n--- a/a.sql\n+++ b/a.sql\n@@ -1 +1 @@\n--- old note\n+++ count;\n';
    const { begin } = setup({ type: 'uncommit' }, { ...agreeable, plan: preview({ patch }) });
    await begin();
    expect(await screen.findByText('--- old note')).toHaveClass('diff-deleted');
    expect(screen.getByText('+++ count;')).toHaveClass('diff-added');
  });

  it('shows everything the plan says, then runs it', async () => {
    const { host, user, begin } = setup({ type: 'uncommit' }, {
      ...agreeable,
      plan: preview({
        warnings: ['Careful.'],
        files: { heading: 'Files affected', paths: ['a.txt'] },
        commits: { heading: 'Commits', items: [commit({ subject: 'Old work' })], total: 5 },
      }),
    });
    await begin();
    const dialog = await screen.findByRole('dialog', { name: 'Do it' });
    for (const text of ['Does the thing.', 'Careful.', 'a.txt', 'Old work', 'and 4 more', 'git status', 'Looks around.', 'You can undo this with one click.']) {
      expect(dialog).toHaveTextContent(text);
    }
    expect(button('Do it now')).toHaveFocus();
    // Long lists scroll, which has to work with the keyboard too.
    for (const name of ['Files affected', 'Commits']) expect(screen.getByRole('list', { name })).toHaveAttribute('tabindex', '0');
    await user.click(button('Do it now'));
    expect(host.executed()).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does nothing when cancelled', async () => {
    const { host, user, begin } = setup({ type: 'uncommit' }, { ...agreeable, plan: preview() });
    await begin();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(host.executed()).toEqual([]);
    await waitFor(() => expect(outcome).toBeNull());
  });

  it('puts the focus on Cancel when work could be lost', async () => {
    const { begin } = setup({ type: 'discard', paths: ['a'] }, { ...agreeable, plan: preview({ risk: 'danger' }) });
    await begin();
    await waitFor(() => expect(button('Cancel')).toHaveFocus());
  });

  it('looks different when a push would overwrite the remote', async () => {
    const icon = async (risk: 'safe' | 'danger') => {
      const { begin } = setup({ type: 'push', force: true }, { ...agreeable, plan: preview({ risk }) });
      await begin();
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(dialog).toHaveClass(`risk-${risk}`));
      const drawing = dialog.querySelector('.title-icon')!.innerHTML;
      cleanup();
      return drawing;
    };
    expect(await icon('danger')).not.toBe(await icon('safe'));
  });

  it('asks again when the repository changed in the meantime', async () => {
    let attempts = 0;
    const { host, user, begin } = setup({ type: 'uncommit' }, {
      plan: preview(),
      execute: () =>
        attempts++ === 0
          ? { status: 'changed', plan: plan({ summary: 'Now does more.', fingerprint: 'print-2' }) }
          : { status: 'done', message: 'Done.', undoable: false },
    });
    await begin();
    await user.click(await screen.findByRole('button', { name: 'Do it now' }));
    expect(await screen.findByText(/files stayed as they were/)).toBeInTheDocument();
    expect(screen.getByText('Now does more.')).toBeInTheDocument();
    await user.click(button('Do it now'));
    await screen.findByText('Done.');
    expect(host.sent('execute').map(({ fingerprint }) => fingerprint)).toEqual(['print-1', 'print-2']);
  });

  it('opens when the repository changed under an action without a preview', async () => {
    const { begin } = setup({ type: 'uncommit' }, { ...agreeable, execute: () => ({ status: 'changed', plan: plan() }) });
    await begin();
    expect(await screen.findByText(/files stayed as they were/)).toBeInTheDocument();
  });

  it('has no accessibility problems', async () => {
    const { begin } = setup({ type: 'merge', source: 'x', strategy: 'auto' }, { ...agreeable, plan: preview({ warnings: ['W'] }) });
    await begin();
    await screen.findByText('git status');
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });
});

describe('forms', () => {
  it('plan again as you type, and only complain once you did', async () => {
    const { host, user, begin } = setup({ type: 'createBranch', name: '', checkout: true }, {
      ...agreeable,
      plan: ({ operation }) =>
        operation.type === 'createBranch' && /^[\w-]+$/.test(operation.name)
          ? { ok: true, plan: plan({ confirmLabel: 'Create branch' }), needsConfirm: false }
          : { ok: false, problem: 'Bad name.' },
    });
    await begin();
    const input = await screen.findByLabelText('Branch name');
    expect(input).toHaveFocus();
    await waitFor(() => expect(host.sent('plan')).toHaveLength(1));
    expect(screen.queryByText('Bad name.')).not.toBeInTheDocument();
    await user.type(input, 'a b');
    expect(await screen.findByText('Bad name.')).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, 'login');
    await user.click(screen.getByLabelText('Switch to the new branch'));
    await user.click(await screen.findByRole('button', { name: 'Create branch' }));
    expect(host.executed()).toEqual([{ type: 'createBranch', name: 'login', checkout: false }]);
  });

  it('never runs a plan that belongs to older input', async () => {
    const { user, begin } = setup({ type: 'renameBranch', from: 'old', to: 'old' }, { ...agreeable, plan: preview() });
    await begin();
    await screen.findByText('git status');
    await user.type(screen.getByLabelText('New name for old'), 'x');
    expect(button('Continue')).toBeDisabled();
  });

  it('say where a branch starts', async () => {
    const { begin } = setup({ type: 'createBranch', name: '', checkout: true, startPoint: 'a'.repeat(40) }, { ...agreeable, plan: preview() });
    await begin();
    expect(await screen.findByLabelText('Start from')).toHaveDisplayValue('aaaaaaa');
  });

  it.each([
    [{ type: 'merge', source: 'x', strategy: 'auto' }, 'squash', false, 4],
    [{ type: 'merge', source: 'x', strategy: 'auto' }, 'ff-only', true, 5],
    [{ type: 'pull', strategy: 'merge' }, 'rebase', false, 3],
  ] as const)('let you choose how to combine: %j', async (operation, choice, expert, options) => {
    const { host, user, begin } = setup(operation, { ...agreeable, plan: preview() }, expert);
    await begin();
    const select = await screen.findByLabelText('How to combine');
    expect(select.querySelectorAll('option')).toHaveLength(options);
    await user.selectOptions(select, choice);
    await user.click(await screen.findByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toEqual([{ ...operation, strategy: choice }]);
  });

  it('show an error when planning breaks', async () => {
    const { begin } = setup({ type: 'pull', strategy: 'merge' }, {
      plan: () => {
        throw new Error('No repository.');
      },
    });
    await begin();
    expect(await screen.findByText('No repository.')).toBeInTheDocument();
  });
});
