import { act, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { OperationsProvider, useOperations } from '../../webview/src/lib/operations';
import { commit, local, OID, remote, repoState, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const refs = [
  local('main', { isHead: true, oid: OID('a') }),
  local('feature', { oid: OID('b') }),
  remote('origin/main', { oid: OID('c') }),
  { ...tag('v1'), oid: OID('d') },
];
const subjects: Record<string, string> = { [OID('a')]: 'On main', [OID('b')]: 'On feature', [OID('c')]: 'On the server', [OID('d')]: 'Released', [OID('e')]: 'From the graph' };
const details = (oid: string) => ({ ...commit({ oid, subject: subjects[oid]! }), body: '', files: [], published: false, inHead: true, signature: null });
const NOTE = /Fetch first to start from the newest commits/;

function Start({ operation }: { operation: OperationRequest }) {
  const { start } = useOperations();
  return (
    <button type="button" onClick={() => void start(operation)}>
      Start
    </button>
  );
}

async function setup(operation: Partial<Extract<OperationRequest, { type: 'createBranch' }>> = {}, handlers: ConstructorParameters<typeof FakeHost>[0] = {}, repo = repoState({ refs })) {
  const host = new FakeHost({ ...agreeable, getCommit: ({ oid }) => details(oid), ...handlers });
  const user = show(
    <OperationsProvider repo={repo} expert={false}>
      <Start operation={{ type: 'createBranch', name: '', checkout: true, ...operation }} />
    </OperationsProvider>,
    host,
  );
  await user.click(screen.getByRole('button', { name: 'Start' }));
  const select = await screen.findByRole('combobox', { name: 'Start from' });
  const planned = () => host.sent('plan').at(-1)?.operation;
  const create = async () => {
    await user.type(screen.getByLabelText('Branch name'), 'topic');
    await user.click(await screen.findByRole('button', { name: 'Do it now' }));
  };
  return { host, user, select, planned, create };
}

describe('where a new branch starts', () => {
  it('is what’s checked out until something else is chosen, with the name first', async () => {
    const { host, select, create } = await setup();
    expect(select).toHaveValue('refs/heads/main');
    expect(screen.getByLabelText('Branch name')).toHaveFocus();
    expect(select).toHaveAccessibleName('Start from');
    await waitFor(() => expect(select).toHaveAccessibleDescription(/^aaaaaaa “On main”, /));
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(within(select).getAllByRole('group').map((group) => group.getAttribute('label'))).toEqual(['Your branches', 'On the remote', 'Tags']);
    await create();
    expect(host.executed()).toEqual([{ type: 'createBranch', name: 'topic', checkout: true }]);
  });

  it('is reached with the keyboard right after the name', async () => {
    const { user, select } = await setup();
    await user.tab();
    expect(select).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Switch to the new branch')).toHaveFocus();
  });

  it('goes into the request when chosen, and out again for what’s checked out', async () => {
    const { host, user, select, planned, create } = await setup();
    await user.selectOptions(select, 'origin/main');
    await waitFor(() => expect(planned()).toMatchObject({ startPoint: 'refs/remotes/origin/main' }));
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    // Nothing was typed yet, so there’s nothing to complain about.
    expect(screen.getByLabelText('Branch name')).toHaveValue('');
    await user.selectOptions(select, 'main');
    await waitFor(() => expect(planned()).toEqual({ type: 'createBranch', name: '', checkout: true }));
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    await create();
    expect(host.executed()).toEqual([{ type: 'createBranch', name: 'topic', checkout: true }]);
  });

  it('is created from the chosen one', async () => {
    const { host, user, select, create } = await setup();
    await user.selectOptions(select, 'v1');
    await create();
    expect(host.executed()).toEqual([{ type: 'createBranch', name: 'topic', checkout: true, startPoint: 'refs/tags/v1' }]);
  });

  it('keeps the commit the form was opened for in the list', async () => {
    const { host, user, select, create } = await setup({ startPoint: OID('e') });
    expect(select).toHaveValue(OID('e'));
    expect(select).toHaveDisplayValue('eeeeeee');
    expect(await screen.findByText(/“From the graph”/)).toBeInTheDocument();
    await user.selectOptions(select, 'feature');
    expect(within(select).getByRole('option', { name: 'eeeeeee' })).toBeInTheDocument();
    await user.selectOptions(select, 'eeeeeee');
    await create();
    expect(host.executed()).toEqual([{ type: 'createBranch', name: 'topic', checkout: true, startPoint: OID('e') }]);
  });

  it.each([
    ['the sidebar', undefined],
    ['another commit in the graph', OID('f')],
  ])('can go back to what’s checked out without a branch, when opened from %s', async (_name, startPoint) => {
    const head = { ...repoState().head, branch: null, oid: OID('e') };
    const { host, user, select, create } = await setup(startPoint ? { startPoint } : {}, {}, repoState({ refs, head }));
    await user.selectOptions(select, 'feature');
    await user.selectOptions(select, 'eeeeeee');
    await create();
    expect(host.executed()).toEqual([{ type: 'createBranch', name: 'topic', checkout: true }]);
  });

  it('never shows the commit of an earlier choice, even when its answer comes last', async () => {
    let answerSlow = () => {};
    const { user, select } = await setup({}, {
      getCommit: ({ oid }) =>
        oid === OID('b') ? new Promise((resolve) => (answerSlow = () => resolve(details(oid)))) : details(oid),
    });
    await screen.findByText(/“On main”/);
    await user.selectOptions(select, 'feature');
    // Not the one of main while this one is on its way.
    expect(screen.queryByText(/“On main”/)).not.toBeInTheDocument();
    await user.selectOptions(select, 'v1');
    await screen.findByText(/“Released”/);
    await act(async () => answerSlow());
    expect(screen.queryByText(/“On feature”/)).not.toBeInTheDocument();
    expect(screen.getByText(/“Released”/)).toBeInTheDocument();
  });

  it('plans again and still shows the choice when that branch is deleted meanwhile', async () => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ refs }), getCommit: ({ oid }) => details(oid) });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'New branch' }));
    const select = await screen.findByRole('combobox', { name: 'Start from' });
    await user.selectOptions(select, 'feature');
    await waitFor(() => expect(host.sent('plan').at(-1)?.operation).toMatchObject({ startPoint: 'refs/heads/feature' }));
    const before = host.sent('plan').length;
    host.update(ready({ refs: refs.filter((ref) => ref.name !== 'feature') }));
    await waitFor(() => expect(host.sent('plan')).toHaveLength(before + 1));
    expect(host.sent('plan').at(-1)?.operation).toMatchObject({ startPoint: 'refs/heads/feature' });
    expect(select).toHaveValue('refs/heads/feature');
    expect(select).toHaveDisplayValue('feature');
    expect(select).toHaveAccessibleDescription('');
  });

  it('has no accessibility problems with a remote branch chosen', async () => {
    const { user, select } = await setup();
    await user.selectOptions(select, 'origin/main');
    await screen.findByText(/“On the server”/);
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });
});
