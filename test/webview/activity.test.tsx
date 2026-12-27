import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { Activity, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { local, remote } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const counted: Activity = {
  commits: 3,
  cut: false,
  people: [{ name: 'Ada', email: 'ada@example.com', commits: 3 }],
  peopleTotal: 1,
  weeks: [
    { start: 1_700_000_000, commits: 3 },
    { start: 1_700_604_800, commits: 0 },
  ],
  weeksPerBar: 1,
  files: [{ path: 'src/-a “b”.ts', commits: 2 }],
};

function open(answer: (params: { period: string; ref: string | null }) => Activity | Promise<Activity> = () => counted, state: Partial<RepoState> = {}) {
  const host = new FakeHost({ ...agreeable, getState: () => ready({ refs: [local('main'), remote('origin/main')], ...state }), getActivity: answer });
  const user = show(<App view="activity" />, host);
  return { host, user };
}

describe('the project activity tab', () => {
  it('shows commits, weeks, people and files, with a table for screen readers', async () => {
    const { host, user } = open();
    expect(await screen.findByText('3 commits by 1 person in the last 90 days. Merges aren’t counted.')).toBeInTheDocument();
    const table = within(screen.getByRole('table', { name: 'Commits per week' }));
    expect(table.getAllByRole('row')).toHaveLength(3);
    expect(screen.getByRole('list', { name: 'People' })).toHaveTextContent('Ada ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Show history of src/-a “b”.ts' }));
    expect(host.sent('openGraph')).toEqual([{ target: { file: 'src/-a “b”.ts' } }]);
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
  });

  it('counts again for another period or branch', async () => {
    const { host, user } = open();
    await screen.findByRole('table');
    await user.selectOptions(screen.getByLabelText('Period'), 'Everything');
    await user.selectOptions(screen.getByLabelText('Branch'), 'origin/main');
    await waitFor(() => expect(host.sent('getActivity').at(-1)).toEqual({ period: 'all', ref: 'refs/remotes/origin/main' }));
    expect(await screen.findByText(/so far\. Merges/)).toBeInTheDocument();
  });

  it('keeps an older answer from replacing a newer one', async () => {
    let first!: (value: Activity) => void;
    const { user } = open(({ period }) => (period === '90d' ? new Promise((resolve) => (first = resolve)) : { ...counted, commits: 7 }));
    expect(await screen.findByText('Counting…')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Period'), 'Last 30 days');
    expect(await screen.findByText(/^7 commits/)).toBeInTheDocument();
    first(counted);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText(/^7 commits/)).toBeInTheDocument();
  });

  it('says when there’s nothing, and draws no empty chart', async () => {
    open(() => ({ ...counted, commits: 0, people: [], peopleTotal: 0, weeks: [], files: [] }));
    expect(await screen.findByText('No commits in the last 90 days.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('says when it counted only part, or older commits are missing', async () => {
    open(() => ({ ...counted, cut: true, peopleTotal: 4 }), { shallow: true });
    expect(await screen.findByText(/newest 3\./)).toBeInTheDocument();
    expect(screen.getByText(/aren’t on your computer/)).toBeInTheDocument();
    expect(screen.getByText('3 more aren’t listed.')).toBeInTheDocument();
  });

  it('says what went wrong', async () => {
    open(() => Promise.reject(new Error('This branch doesn’t exist anymore. Choose another one.')));
    expect(await screen.findByText('This branch doesn’t exist anymore. Choose another one.')).toBeInTheDocument();
  });

  it('is one link away from the sidebar', async () => {
    const host = new FakeHost({ ...agreeable, getState: () => ready() });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'Project activity' }));
    expect(host.sent('openActivity')).toHaveLength(1);
  });
});
