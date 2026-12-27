import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { WebsiteInfo } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, remote, repoState } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const github: WebsiteInfo = { available: true, name: 'GitHub', request: 'pull request' };
const refs = [
  local('main', { upstream: 'origin/main' }),
  local('topic', { upstream: 'origin/topic' }),
  local('mine'),
  remote('origin/main'),
  remote('origin/topic'),
  remote('origin/other'),
];

async function sidebar(info: WebsiteInfo | null = github, handlers: ConstructorParameters<typeof FakeHost>[0] = {}, state: object = {}) {
  const host = new FakeHost({ ...agreeable, getState: () => ready({ refs, ...state }), getWebsite: () => info!, ...handlers });
  const user = show(<App view="sidebar" />, host);
  await screen.findByRole('button', { name: 'Find an action' });
  await waitFor(() => expect(host.sent('getWebsite').length).toBeGreaterThan(0));
  return { host, user };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('the sidebar with a website', () => {
  it('starts a pull request for the current branch, with the server’s word', async () => {
    const { host, user } = await sidebar({ available: true, name: 'GitLab', request: 'merge request' });
    await user.click(await screen.findByRole('button', { name: 'Start a merge request' }));
    expect(host.sent('openWebsite')).toEqual([{ target: { kind: 'pullRequest', ref: 'refs/heads/main' } }]);
  });

  it('offers no pull request when the host says there’s none', async () => {
    await sidebar({ available: true, name: 'GitHub', request: null });
    await screen.findByRole('button', { name: 'Open topic on GitHub' });
    expect(screen.queryByRole('button', { name: /Start a/ })).not.toBeInTheDocument();
  });

  it('asks for the website only once for the whole sidebar', async () => {
    const { host } = await sidebar();
    await screen.findByRole('button', { name: 'Open topic on GitHub' });
    expect(host.sent('getWebsite')).toHaveLength(1);
  });

  it('opens and copies branches that are on a remote, and not the others', async () => {
    const { host, user } = await sidebar();
    await user.click(await screen.findByRole('button', { name: 'Open topic on GitHub' }));
    await user.click(button('Copy link to topic'));
    expect(host.sent('openWebsite')).toEqual([{ target: { kind: 'branch', ref: 'refs/heads/topic' } }]);
    expect(host.sent('copyLink')).toEqual([{ target: { kind: 'branch', ref: 'refs/heads/topic' } }]);
    expect(screen.queryByRole('button', { name: /Open mine on|Copy link to mine/ })).not.toBeInTheDocument();
    await user.click(screen.getByText('On the remote'));
    await user.click(button('Open origin/other on GitHub'));
    expect(host.sent('openWebsite').at(-1)).toEqual({ target: { kind: 'branch', ref: 'refs/remotes/origin/other' } });
  });

  it('shows nothing for a project without a website', async () => {
    await sidebar({ available: false, name: null, request: null });
    expect(screen.queryByRole('button', { name: / on GitHub|on the website|Copy link/ })).not.toBeInTheDocument();
  });

  it('says why a page can’t be opened', async () => {
    const { user } = await sidebar(github, {
      openWebsite: () => {
        throw new Error('“topic” isn’t on a remote yet.');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Open topic on GitHub' }));
    expect(await screen.findByText('“topic” isn’t on a remote yet.')).toBeInTheDocument();
  });

  it('says “the website” for a server without a name', async () => {
    await sidebar({ available: true, name: null, request: null });
    await screen.findByRole('button', { name: 'Open topic on the website' });
  });

  it('opens the project from the list of actions, and starts a request there', async () => {
    const { host, user } = await sidebar();
    await user.click(button('Find an action'));
    await user.type(screen.getByRole('combobox'), 'open the project on its website{Enter}');
    await user.click(button('Find an action'));
    await user.type(screen.getByRole('combobox'), 'start a pull request{Enter}');
    await waitFor(() =>
      expect(host.sent('openWebsite')).toEqual([{ target: { kind: 'project' } }, { target: { kind: 'pullRequest', ref: 'refs/heads/main' } }]),
    );
  });

  it('has no accessibility problems', async () => {
    await sidebar();
    await screen.findByRole('button', { name: 'Start a pull request' });
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations).toEqual([]);
  });
});

describe('a commit with a website', () => {
  async function graph(info: WebsiteInfo) {
    const list = [commit({ oid: OID('a'), parents: [], subject: 'Start' })];
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ refs: [local('main')], head: { ...repoState().head, oid: OID('a') } }),
      getLog: () => ({ commits: list, hasMore: false }),
      getCommit: () => ({ ...list[0]!, body: '', files: [], published: true, signature: null, inHead: true }),
      getWebsite: () => info,
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: /Start/ }));
    await user.click(await screen.findByText('More actions'));
    return { host, user };
  }

  it('can be opened or linked', async () => {
    const { host, user } = await graph(github);
    const panel = within(screen.getByRole('complementary', { name: 'Commit details' }));
    await user.click(await panel.findByRole('button', { name: 'Open on GitHub' }));
    await user.click(panel.getByRole('button', { name: 'Copy link' }));
    expect(host.sent('openWebsite')).toEqual([{ target: { kind: 'commit', commit: OID('a') } }]);
    expect(host.sent('copyLink')).toEqual([{ target: { kind: 'commit', commit: OID('a') } }]);
  });

  it('isn’t looked up again for each commit', async () => {
    const { host, user } = await graph(github);
    await user.click(screen.getByRole('button', { name: 'Close details' }));
    await user.click(await screen.findByRole('option', { name: /Start/ }));
    await screen.findByText('More actions');
    expect(host.sent('getWebsite')).toHaveLength(1);
  });

  it('has no buttons without a website', async () => {
    await graph({ available: false, name: null, request: null });
    expect(screen.queryByRole('button', { name: /Copy link|Open on/ })).not.toBeInTheDocument();
  });
});
