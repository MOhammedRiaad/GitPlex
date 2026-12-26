import { screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { Blame } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { OID } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const problems = async () => (await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id);

describe('skipping commits that only changed the formatting', () => {
  const commit = OID('1');
  const blame = (skips?: boolean | 'broken'): Blame => ({
    status: 'lines',
    commits: { [commit]: { oid: commit, author: 'Ada', email: 'ada@example.com', date: 1_700_000_000, subject: 'Format' } },
    blocks: [{ commit, first: 1, lines: ['one'], original: { path: 'a.ts', first: 1 }, previous: null }],
    ...(skips === undefined ? {} : { skips }),
  });
  const open = (answer: (skip?: boolean) => Blame) => {
    const host = new FakeHost({ ...agreeable, getState: () => ready(), getBlame: ({ skip }) => answer(skip ?? true) });
    return { host, user: show(<App view="blame" target={{ root: '/project', path: 'a.ts' }} />, host) };
  };

  it('puts a commit on the list', async () => {
    const { host, user } = open(() => blame());
    await user.click(await screen.findByRole('button', { name: /^Line 1: Format/ }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Skip this commit' }));
    await waitFor(() => expect(host.sent('plan').map(({ operation }) => operation)).toEqual([{ type: 'skipInBlame', commit }]));
  });

  it('can be switched off when there’s a list', async () => {
    const { host, user } = open((skip) => blame(skip));
    const box = await screen.findByRole('checkbox', { name: 'Skip commits that only changed the formatting' });
    expect(box).toBeChecked();
    await user.click(box);
    await waitFor(() => expect(host.sent('getBlame').at(-1)).toEqual({ path: 'a.ts', commit: null, skip: false }));
    expect(await problems()).toEqual([]);
  });

  it('says when the list can’t be read', async () => {
    open(() => blame('broken'));
    expect(await screen.findByText(/one full commit ID on each line/)).toBeInTheDocument();
  });
});

describe('a template for commit messages', () => {
  const open = (template: string | null) => {
    const host = new FakeHost({ ...agreeable, getState: () => ready({ staged: [{ path: 'a.ts', kind: 'modified' }] }), getTemplate: () => template });
    return { host, user: show(<App view="sidebar" />, host) };
  };
  const box = () => screen.getByRole('textbox', { name: 'Commit message' });

  it('is only there when the project has one, and never overwrites a message', async () => {
    const { user } = open('What:\n\nWhy:');
    await screen.findByRole('button', { name: 'Start from the project’s template' });
    expect(await problems()).toEqual([]);
    await user.type(box(), 'Mine');
    expect(screen.queryByRole('button', { name: /template/ })).toBeNull();
    await user.clear(box());
    await user.click(screen.getByRole('button', { name: /template/ }));
    expect(box()).toHaveValue('What:\n\nWhy:');
    expect(box()).toHaveFocus();
  });

  it('stays out of the way without one', async () => {
    open(null);
    await screen.findByRole('textbox', { name: 'Commit message' });
    expect(screen.queryByRole('button', { name: /template/ })).toBeNull();
  });
});
