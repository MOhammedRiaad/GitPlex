import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { DiffLine, FileDiff, LineSide, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const line = (kind: DiffLine['kind'], text: string, oldLine: number | null, newLine: number | null): DiffLine => ({
  kind,
  text,
  oldLine,
  newLine,
});
const id = '0123456789abcdef';
const diff: FileDiff = {
  status: 'lines',
  id,
  hunks: [
    {
      heading: 'function main() {',
      lines: [
        line('context', 'top', 1, 1),
        line('deleted', 'old', 2, null),
        line('added', 'new', null, 2),
        line('added', 'extra', null, 3),
      ],
    },
    { heading: '', lines: [line('context', 'far', 20, 21), line('added', 'last', null, 22)] },
  ],
};
const file = { path: 'src/app.ts', kind: 'modified' as const };
const target = { root: '/project', path: file.path, side: 'unstaged' as LineSide };

type Handlers = ConstructorParameters<typeof FakeHost>[0];
async function open(handlers: Handlers = {}, state: Partial<RepoState> = {}, side: LineSide = 'unstaged') {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ unstaged: [file], ...state }),
    getFileDiff: () => diff,
    ...handlers,
  });
  const user = show(<App view="lines" target={{ ...target, side }} />, host);
  await screen.findByRole('heading', { name: /app\.ts/ });
  return { host, user };
}
const box = (name: string) => screen.findByRole('checkbox', { name });
const button = (name: string) => screen.getByRole('button', { name });

describe('choosing lines', () => {
  it('stages the chosen lines by their position in the diff', async () => {
    const { host, user } = await open();
    await user.click(await box('Added line 2: new'));
    expect(button('Stage 1 line')).toBeEnabled();
    await user.click(await box('Added line 22: last'));
    await user.click(await box('Deleted line 2: old'));
    await user.click(await box('Added line 2: new'));
    await user.click(button('Stage 2 lines'));
    expect(host.executed()).toEqual([{ type: 'stageLines', path: 'src/app.ts', diff: id, lines: [1, 5] }]);
    // Staging shows in the list, so there's no message about it.
    expect(screen.queryByText('Done.')).not.toBeInTheDocument();
  });

  it('starts with nothing chosen, and nothing to press', async () => {
    await open();
    expect(await box('Added line 2: new')).not.toBeChecked();
    expect(button('Stage lines')).toBeDisabled();
    expect(button('Discard lines')).toBeDisabled();
  });

  it('chooses a whole part, and shows when only some of it is chosen', async () => {
    const { user } = await open();
    const all = (await box('Choose all of part 1')) as HTMLInputElement;
    await user.click(all);
    expect(button('Stage 3 lines')).toBeEnabled();
    await user.click(await box('Added line 3: extra'));
    expect(all).not.toBeChecked();
    expect(all.indeterminate).toBe(true);
    await user.click(all);
    await user.click(all);
    expect(button('Stage lines')).toBeDisabled();
  });

  it('chooses everything in between with Shift, across parts', async () => {
    const { user } = await open();
    await user.click(await box('Deleted line 2: old'));
    fireEvent.click(await box('Added line 22: last'), { shiftKey: true });
    expect(button('Stage 4 lines')).toBeEnabled();
    fireEvent.click(await box('Added line 2: new'), { shiftKey: true });
    expect(button('Stage 1 line')).toBeEnabled();
  });

  it('shows the lines again before discarding them', async () => {
    const patch = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,1 +1,2 @@\n top\n+new\n';
    const { host, user } = await open({
      plan: () => ({ ok: true, plan: plan({ patch, risk: 'danger' }), needsConfirm: true }),
    });
    await user.click(await box('Added line 2: new'));
    await user.click(button('Discard 1 line'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('+new')).toHaveClass('diff-added');
    expect(dialog.queryByText(/diff --git/)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Do it now' }));
    expect(host.executed()).toMatchObject([{ type: 'discardLines', lines: [2] }]);
  });

  it('forgets the choice when the file changes, because the lines aren’t the same anymore', async () => {
    let current = diff;
    const { host, user } = await open({ getFileDiff: () => current });
    await user.click(await box('Added line 2: new'));
    host.update(ready({ unstaged: [file] }));
    await waitFor(() => expect(host.sent('getFileDiff')).toHaveLength(2));
    expect(button('Stage 1 line')).toBeEnabled();
    current = { ...diff, id: 'f'.repeat(16) };
    host.update(ready({ unstaged: [file] }));
    await waitFor(() => expect(button('Stage lines')).toBeDisabled());
  });
});

describe('both sides of a file', () => {
  it('switches between them when both have changes', async () => {
    const { host, user } = await open({}, { staged: [file] });
    await user.click(button('Staged'));
    await user.click(await box('Added line 2: new'));
    expect(screen.queryByRole('button', { name: /Discard/ })).not.toBeInTheDocument();
    await user.click(button('Unstage 1 line'));
    expect(host.sent('getFileDiff').map(({ side }) => side)).toEqual(['unstaged', 'staged']);
    expect(host.executed()).toMatchObject([{ type: 'unstageLines' }]);
  });

  it('says when nothing is left', async () => {
    await open({ getFileDiff: () => ({ status: 'none' }) });
    expect(await screen.findByText('Nothing is left to stage in this file.')).toBeInTheDocument();
    expect(button('Staged')).toBeDisabled();
  });

  it('explains files without lines, errors, and other repositories', async () => {
    const { host } = await open({ getFileDiff: () => ({ status: 'unsupported', reason: 'This file isn’t text.' }) });
    expect(await screen.findByText('This file isn’t text.')).toBeInTheDocument();
    host.update(ready({ root: '/other' }));
    expect(screen.getByText(/in another repository/)).toBeInTheDocument();
  });

  it('shows an error', async () => {
    await open({
      getFileDiff: () => {
        throw new Error('No access.');
      },
    });
    expect(await screen.findByText('No access.')).toBeInTheDocument();
  });
});

describe('showing lines', () => {
  it('marks Windows line endings only when they’re mixed', async () => {
    const withText = (...texts: string[]): FileDiff => ({
      status: 'lines',
      id,
      hunks: [{ heading: '', lines: texts.map((text, index) => line('added', text, null, index + 1)) }],
    });
    let current = withText('a\r', 'b\r');
    const { host } = await open({ getFileDiff: () => current });
    await box('Added line 1: a');
    expect(screen.queryByText('CR')).not.toBeInTheDocument();
    current = { ...withText('a\r', 'b'), id: '1'.repeat(16) } as FileDiff;
    host.update(ready({ unstaged: [file] }));
    expect(await screen.findByText('CR')).toBeInTheDocument();
  });

  it('has no accessibility problems', async () => {
    await open({}, { staged: [file] });
    await box('Added line 2: new');
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });
});
