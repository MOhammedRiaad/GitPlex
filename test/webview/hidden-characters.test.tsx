import { fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../webview/src/App';
import { commit, local, OID } from '../helpers/state';
import { FakeHost, plan, ready, show } from './fakeHost';

const BRANCH = 'feature\u202Egnp';
const FILE = 'notes\u202Etxt.exe';
const AUTHOR = '\u202EAda Lovelace';
const HIDDEN = '\u202E';
const COMMAND = `git branch --delete -- ${BRANCH}`;

/** Everything that can be read: text, and attributes that are shown or spoken. */
function shownText() {
  const attributes = [...document.body.querySelectorAll('*')].flatMap((element) =>
    ['title', 'aria-label', 'placeholder', 'alt', 'label'].map((name) => element.getAttribute(name) ?? ''),
  );
  return [document.body.textContent, ...attributes].join('\n');
}

const noProblems = async () => {
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations).toEqual([]);
};

const repo = { refs: [local('main', { isHead: true }), local(BRANCH)], unstaged: [{ path: FILE, kind: 'modified' as const }] };

function host() {
  return new FakeHost({
    getState: () => ready(repo),
    plan: () => ({
      ok: true,
      plan: plan({ summary: `Deletes “${BRANCH}”.`, warnings: [`${BRANCH} isn’t merged.`], steps: [{ args: [], command: COMMAND, explanation: 'Deletes it.' }], confirmLabel: 'Go' }),
      needsConfirm: true,
    }),
    execute: () => ({ status: 'done', message: `Deleted ${BRANCH}.`, undoable: true }),
  });
}

afterEach(() => vi.restoreAllMocks());

describe('hidden characters in names', () => {
  it('are written out for branches and files, also in the preview, while requests keep the real name', async () => {
    const fake = host();
    const user = show(<App view="sidebar" />, fake);
    await screen.findByRole('region', { name: 'Branches' });
    expect(shownText()).toContain('feature‹U+202E›gnp');
    expect(shownText()).toContain('notes‹U+202E›txt.exe');
    expect(shownText()).not.toContain(HIDDEN);
    await noProblems();

    fake.send({ kind: 'openOperation', operation: { type: 'deleteBranch', branch: BRANCH, force: false } });
    await screen.findByRole('dialog');
    await screen.findByRole('button', { name: 'Go' });
    expect(shownText()).toContain('git branch --delete -- feature‹U+202E›gnp');
    expect(shownText()).not.toContain(HIDDEN);
    await noProblems();
    await user.click(screen.getByRole('button', { name: 'Go' }));
    await screen.findByText('Deleted feature‹U+202E›gnp.');
    expect(fake.executed()).toEqual([{ type: 'deleteBranch', branch: BRANCH, force: false }]);
  });

  it('are put back into a command that somebody copies', async () => {
    const fake = host();
    show(<App view="sidebar" />, fake);
    await screen.findByRole('region', { name: 'Branches' });
    fake.send({ kind: 'openOperation', operation: { type: 'deleteBranch', branch: BRANCH, force: false } });
    const code = await screen.findByText('git branch --delete -- feature‹U+202E›gnp');
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => code.textContent! } as Selection);
    const setData = vi.fn();
    fireEvent.copy(code, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', COMMAND);
  });

  it('are written out for authors and commit titles, and left out of initials', async () => {
    const item = commit({ oid: OID('a'), parents: [], author: AUTHOR, subject: `Fix ${HIDDEN}it` });
    const fake = new FakeHost({ getState: () => ready(repo), getLog: () => ({ commits: [item], hasMore: false }), getNotedCommits: () => [] });
    show(<App view="graph" />, fake);
    await screen.findByRole('option', { name: /Fix ‹U\+202E›it/ });
    expect(shownText()).toContain('‹U+202E›Ada Lovelace');
    expect(shownText()).not.toContain(HIDDEN);
    expect(document.querySelector('.avatar')).toHaveTextContent('AL');
  });
});

describe('right-to-left names', () => {
  it('are set apart from the sentence around them', () => {
    const { container } = render(<p>Merge “{'ענף-חדש'}” into main.</p>);
    expect(container.querySelector('bdi')).toHaveTextContent(/^ענף-חדש$/);
    expect(container).toHaveTextContent('Merge “ענף-חדש” into main.');
    expect(container.querySelector('p')!.children).toHaveLength(1);
  });

  it('stay plain text in options, which can’t hold elements', () => {
    const { container } = render(
      <select>
        <option value="ענף">ענף</option>
      </select>,
    );
    expect(container.querySelector('bdi')).toBeNull();
  });

  it('leave the values of fields as they are', () => {
    render(<input aria-label="Name" defaultValue={BRANCH} />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(BRANCH);
  });
});

describe('a title in a right-to-left script', () => {
  it('loses its end when it’s too long, and one that only quotes such a name doesn’t turn around', () => {
    render(
      <>
        <span>ענף חדש</span>
        <span>Fix ענף חדש</span>
        <span dir="ltr">ענף ישן</span>
      </>,
    );
    expect(screen.getByText('ענף חדש', { selector: 'span > bdi', exact: true, ignore: 'span:not([dir]) *' }).parentElement).toHaveAttribute('dir', 'rtl');
    expect(document.querySelectorAll('[dir="rtl"]')).toHaveLength(1);
    expect(screen.getByText('ענף ישן').closest('span')).toHaveAttribute('dir', 'ltr');
  });
});
