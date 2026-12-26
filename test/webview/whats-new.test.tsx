import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import type { CommitDetails, ReleaseNotes } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, repoState, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const notes = (more: Partial<ReleaseNotes> = {}): ReleaseNotes => ({
  since: 'refs/tags/v1',
  groups: [
    { title: 'New', items: [{ oid: OID('a'), author: 'Ada', text: 'Remember me' }] },
    { title: 'Fixed', items: [{ oid: OID('b'), author: 'Bo', text: 'Crash' }] },
  ],
  people: ['Ada', 'Bo'],
  takenBack: 0,
  more: false,
  ...more,
});
const refs = [local('main'), tag('v1'), tag('v2')];

describe('release notes in the comparison', () => {
  const open = (answer: ReleaseNotes, target = {}) => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ refs }),
      getComparison: () => ({ left: commit(), right: commit(), related: true, from: OID('c'), onlyLeft: { items: [], total: 0 }, onlyRight: { items: [commit()], total: 1 }, files: [] }),
      getReleaseNotes: () => answer,
    });
    const user = show(<App view="compare" target={{ root: repoState().root, left: 'refs/tags/v1', right: 'refs/tags/v2', notes: true, ...target }} />, host);
    return { host, user };
  };

  it('can be changed and copied', async () => {
    const { host, user } = open(notes({ takenBack: 2, more: true }));
    const text = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Release notes' });
    await screen.findByRole('textbox', { name: 'Release notes' });
    expect(text().value).toBe('### New\n\n- Remember me\n\n### Fixed\n\n- Crash');
    expect(screen.getByText('Leaves out 2 commits that cancel each other out.')).toBeInTheDocument();
    expect(screen.getByText('Only has the newest 1,000 commits.')).toBeInTheDocument();
    await user.click(screen.getByLabelText(/Markdown/));
    await user.click(screen.getByLabelText('Name the people who did it'));
    expect(text().value).toBe('New:\n- Remember me (Ada)\n\nFixed:\n- Crash (Bo)\n\nThanks to Ada and Bo.');
    await user.type(text(), ' Bye');
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copied.')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toMatch(/Ada and Bo\. Bye$/);
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('No'));
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText(/The text is selected now/)).toBeInTheDocument();
    expect(text()).toHaveFocus();
    expect(host.sent('getReleaseNotes')).toEqual([{ left: 'refs/tags/v1', right: 'refs/tags/v2' }]);
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id)).toEqual([]);
  });

  it('are only made when someone opens them, and can be empty', async () => {
    const { host, user } = open(notes({ groups: [], takenBack: 2 }), { notes: false });
    await user.click(await screen.findByText('Release notes'));
    expect(await screen.findByText(/Every change was taken back again/)).toBeInTheDocument();
    expect(host.sent('getReleaseNotes')).toHaveLength(1);
    document.body.innerHTML = '';
    open(notes({ groups: [] }));
    expect(await screen.findByText(/There’s nothing to list/)).toBeInTheDocument();
  });
});

describe('ways to see what’s new', () => {
  it('start from a tag in the sidebar', async () => {
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ refs }),
      openWhatsNew: ({ tag: name }) => {
        if (name === 'v1') throw new Error('v1 is the first version.');
        return null;
      },
    });
    const user = show(<App view="sidebar" />, host);
    await user.click(await screen.findByRole('button', { name: 'What’s new in v2' }));
    await user.click(screen.getByRole('button', { name: 'What’s new in v1' }));
    expect(await screen.findByText('v1 is the first version.')).toBeInTheDocument();
    expect(host.sent('openWhatsNew')).toEqual([{ tag: 'v2' }, { tag: 'v1' }]);
  });

  it('fill in the message of a new tag', async () => {
    let answer: ReleaseNotes | Error = notes();
    const host = new FakeHost({
      ...agreeable,
      getState: () => ready({ refs }),
      getLog: () => ({ commits: [commit()], hasMore: false }),
      getCommit: (): CommitDetails => ({ ...commit(), body: '', files: [], published: false, inHead: true, signature: null }),
      getReleaseNotes: () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    const user = show(<App view="graph" />, host);
    await user.click(await screen.findByRole('option', { name: new RegExp(commit().subject) }));
    await user.click(await screen.findByText('More actions'));
    await user.click(screen.getByRole('button', { name: 'Tag this commit' }));
    const dialog = within(await screen.findByRole('dialog'));
    const message = dialog.getByLabelText<HTMLTextAreaElement>('Message (optional)');
    await user.type(message, 'Third');
    const fill = dialog.getByRole('button', { name: 'Add what’s new since the last version' });
    await user.click(fill);
    expect(await dialog.findByText('Added what changed since v1.')).toBeInTheDocument();
    expect(message.value).toBe('Third\n\nNew:\n- Remember me\n\nFixed:\n- Crash');
    await waitFor(() => expect(host.sent('plan').at(-1)).toMatchObject({ operation: { message: message.value } }));
    for (const [next, text] of [
      [notes({ since: null }), 'There’s no earlier version to compare it with.'],
      [notes({ groups: [] }), 'Nothing is new since v1.'],
      [new Error('Broken.'), 'Broken.'],
    ] as const) {
      answer = next;
      await user.click(fill);
      expect(await dialog.findByText(text)).toBeInTheDocument();
    }
    expect(message.value).toContain('Third');
    expect(host.sent('getReleaseNotes')[0]).toEqual({ left: null, right: commit().oid });
  });
});
