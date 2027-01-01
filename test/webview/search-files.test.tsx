import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { FoundInFiles } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { commit, local, OID, repoState, tag } from '../helpers/state';
import { agreeable, FakeHost, ready, show } from './fakeHost';

const refs = [local('main'), tag('v1')];
const found = (more: Partial<FoundInFiles> = {}): FoundInFiles => ({
  version: commit({ oid: OID('b') }),
  files: [
    { path: 'src/a.ts', matches: [{ line: 3, text: 'say hello', start: 4, end: 9 }, { line: 8, text: 'hello, by pattern' }] },
    { path: 'README.md', matches: [{ line: 1, text: 'hello', start: 0, end: 5 }] },
  ],
  lines: 3,
  more: false,
  ...more,
});

const open = async (answer: () => FoundInFiles | Promise<FoundInFiles>, mode: 'beginner' | 'expert' = 'beginner', root = repoState().root) => {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ refs }, mode),
    searchFiles: answer,
    openVersion: () => {
      throw new Error('“a.ts” isn’t in that version.');
    },
  });
  const user = show(<App view="search" target={{ root, version: 'refs/heads/main' }} />, host);
  await waitFor(() => expect(document.querySelector('form, .empty:not([role="status"])')).not.toBeNull());
  return { host, user };
};

describe('searching the files of a version', () => {
  it('lists the lines, and opens one', async () => {
    const { host, user } = await open(() => found());
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    expect(screen.queryByLabelText('Regular expression')).toBeNull();
    await user.type(screen.getByLabelText('Text to find'), 'hello{Enter}');
    expect(await screen.findByText('“hello” is in 3 lines of 2 files.')).toBeInTheDocument();
    const lines = within(screen.getByRole('list', { name: 'Lines in src/a.ts' }));
    expect(lines.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['3say hello', '8hello, by pattern']);
    expect(lines.getByText('hello', { selector: 'mark' })).toBeInTheDocument();
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id)).toEqual([]);
    await user.click(lines.getByRole('button', { name: /3/ }));
    expect(host.sent('openVersion')).toEqual([{ commit: OID('b'), path: 'src/a.ts', line: 3 }]);
    expect(await screen.findByText('“a.ts” isn’t in that version.')).toBeInTheDocument();
  });

  it('searches again when a choice changes', async () => {
    const { host, user } = await open(() => found({ files: [], lines: 0 }), 'expert');
    await user.selectOptions(screen.getByLabelText('In the files of'), 'v1');
    expect(host.sent('searchFiles')).toEqual([]);
    await user.type(screen.getByLabelText('Text to find'), 'x');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No file of v1 has “x”.')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Match upper and lower case'));
    await user.click(screen.getByLabelText('Regular expression'));
    await user.selectOptions(screen.getByLabelText('In the files of'), 'main');
    const base = { version: 'refs/tags/v1', query: 'x', matchCase: false, pattern: false };
    expect(host.sent('searchFiles')).toEqual([
      base,
      { ...base, matchCase: true },
      { ...base, matchCase: true, pattern: true },
      { version: 'refs/heads/main', query: 'x', matchCase: true, pattern: true },
    ]);
  });

  it('shows the newest search only, and what went wrong', async () => {
    const answers: ((value: FoundInFiles) => void)[] = [];
    const { user } = await open(() => new Promise((resolve) => answers.push(resolve)));
    await user.type(screen.getByLabelText('Text to find'), 'a{Enter}');
    expect(screen.getByText('Searching…')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Text to find'), 'b{Enter}');
    answers[1]!(found({ more: true, lines: 1200 }));
    expect(await screen.findByText('1,200 lines have “ab”. These are the first ones.')).toBeInTheDocument();
    answers[0]!(found({ files: [], lines: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText(/1,200 lines/)).toBeInTheDocument();
    document.body.innerHTML = '';
    const failing = await open(() => {
      throw new Error('Too many lines have this.');
    });
    await failing.user.type(screen.getByLabelText('Text to find'), 'a{Enter}');
    expect(await screen.findByText('Too many lines have this.')).toBeInTheDocument();
  });

  it('doesn’t mix up repositories', async () => {
    await open(() => found(), 'beginner', '/another');
    expect(screen.getByText(/about another repository/)).toBeInTheDocument();
  });
});
