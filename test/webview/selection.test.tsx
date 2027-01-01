import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMenuArgument } from '../../src/host/menu';
import type { MenuAction, ViewMenuAction } from '../../src/shared/menu';
import type { CommitSummary, OperationRequest, Ref, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { menuFor } from '../helpers/menu';
import { commit, local, OID, repoState, tag } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';
import { contextOf } from './vscodeContext';

const one = (digit: string, subject: string, parent: string | null, more: Partial<CommitSummary> = {}) =>
  commit({ oid: OID(digit), parents: parent ? [OID(parent)] : [], subject, ...more });
// “main” is on One. Side is on another branch.
const commits: CommitSummary[] = [
  one('1', 'One', '2'),
  one('9', 'Side', '3'),
  one('2', 'Two', '3'),
  one('3', 'Three', '4'),
  one('4', 'Four', '5'),
  one('5', 'Five', null),
];
const refs: Ref[] = [local('main', { isHead: true, oid: OID('1') }), local('side', { oid: OID('9') }), { ...tag('v1'), oid: OID('4') }];
const head = { ...repoState().head, oid: OID('1') };

interface Options {
  mode?: 'beginner' | 'expert';
  list?: () => CommitSummary[];
  handlers?: object;
  repo?: Partial<RepoState>;
}

async function open({ mode = 'beginner', list = () => commits, handlers = {}, repo = {} }: Options = {}) {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ refs, head, ...repo }, mode),
    getLog: ({ limit }) => ({ commits: list().slice(0, limit), hasMore: list().length > limit }),
    getCommit: ({ oid }) => ({
      ...list().find((c) => c.oid === oid)!,
      body: `About ${list().find((c) => c.oid === oid)!.subject}.`,
      files: [],
      published: false,
      signature: null,
      inHead: oid !== OID('9'),
    }),
    plan: () => ({ ok: true, plan: plan(), needsConfirm: false }),
    ...handlers,
  });
  const user = show(<App view="graph" />, host);
  await screen.findByRole('listbox');
  return { host, user };
}

type User = ReturnType<typeof userEvent.setup>;

const listbox = () => screen.getByRole('listbox');
const row = (subject: string) => within(listbox()).getByText(subject, { selector: '.ellipsis' }).closest<HTMLElement>('[role="option"]')!;
const subjectOf = (element: Element) => element.querySelector('.commit-subject > .ellipsis')!.textContent;
const selected = () => within(listbox()).queryAllByRole('option', { selected: true }).map(subjectOf);
const activeRow = () => subjectOf(document.getElementById(listbox().getAttribute('aria-activedescendant')!)!);
const panel = () => screen.getByRole('complementary', { name: 'Selected commits' });
const hints = () => [...panel().querySelectorAll('p.hint')].map((element) => element.textContent);
const buttons = () => [...panel().querySelectorAll('.button-row button')].map((element) => element.textContent);

async function holding(user: User, key: 'Control' | 'Meta' | 'Shift', work: () => Promise<unknown>) {
  await user.keyboard(`{${key}>}`);
  await work();
  await user.keyboard(`{/${key}}`);
}
const ctrlClick = (user: User, subject: string) => holding(user, 'Control', () => user.click(row(subject)));
const shiftClick = (user: User, subject: string) => holding(user, 'Shift', () => user.click(row(subject)));
async function select(user: User, ...subjects: string[]) {
  await user.click(row(subjects[0]!));
  for (const subject of subjects.slice(1)) await ctrlClick(user, subject);
}

describe('selecting with the mouse', () => {
  it('adds and removes with Ctrl, or ⌘', async () => {
    const { user } = await open();
    await user.click(row('Two'));
    await ctrlClick(user, 'Four');
    await holding(user, 'Meta', () => user.click(row('One')));
    expect(selected()).toEqual(['One', 'Two', 'Four']);
    expect(activeRow()).toBe('One');
    await ctrlClick(user, 'Two');
    expect(selected()).toEqual(['One', 'Four']);
    await user.click(row('Five'));
    expect(selected()).toEqual(['Five']);
  });

  it('selects ranges with Shift from the last plain or Ctrl click', async () => {
    const { user } = await open();
    await user.click(row('Two'));
    await shiftClick(user, 'Four');
    expect(selected()).toEqual(['Two', 'Three', 'Four']);
    await shiftClick(user, 'One');
    expect(selected()).toEqual(['One', 'Side', 'Two']);
    await ctrlClick(user, 'Four');
    await holding(user, 'Control', () => shiftClick(user, 'Five'));
    expect(selected()).toEqual(['One', 'Side', 'Two', 'Four', 'Five']);
  });

  it('selects no text with Shift', async () => {
    await open();
    expect(fireEvent.mouseDown(row('Two'), { shiftKey: true })).toBe(false);
    expect(listbox()).toHaveFocus();
    expect(fireEvent.mouseDown(row('Two'))).toBe(true);
  });

  it('says so to screen readers', async () => {
    const { user } = await open();
    expect(listbox()).toHaveAttribute('aria-multiselectable', 'true');
    await select(user, 'Two', 'Four');
    expect(within(listbox()).getAllByRole('option').map((element) => element.getAttribute('aria-selected'))).toEqual([
      'false',
      'false',
      'true',
      'false',
      'true',
      'false',
    ]);
  });
});

describe('selecting with the keyboard', () => {
  it('extends with Shift, and goes back to one with Escape', async () => {
    const { user } = await open();
    await user.click(row('Two'));
    const steps: [string, string[]][] = [
      ['{Shift>}{ArrowDown}{/Shift}', ['Two', 'Three']],
      ['{Shift>}{ArrowDown}{/Shift}', ['Two', 'Three', 'Four']],
      ['{Shift>}{ArrowUp}{/Shift}', ['Two', 'Three']],
      ['{Shift>}{Home}{/Shift}', ['One', 'Side', 'Two']],
      ['{Shift>}{End}{/Shift}', ['Two', 'Three', 'Four', 'Five']],
      ['{Shift>}{PageUp}{/Shift}', ['One', 'Side', 'Two']],
      ['{Shift>}{PageDown}{/Shift}', ['Two', 'Three', 'Four', 'Five']],
      ['{Escape}', ['Five']],
      ['{Escape}', ['Five']],
      ['{ArrowUp}', ['Four']],
    ];
    for (const [key, expected] of steps) {
      await user.keyboard(key);
      expect(selected(), key).toEqual(expected);
    }
  });

  it('moves with Ctrl without selecting, and adds with Ctrl+Space', async () => {
    const { user } = await open();
    await user.click(row('One'));
    await user.keyboard('{Control>}{ArrowDown}{ArrowDown}{/Control}');
    expect(selected()).toEqual(['One']);
    expect(activeRow()).toBe('Two');
    expect(row('Two')).toHaveClass('active');
    expect(row('One')).not.toHaveClass('active');
    await user.keyboard('{Control>} {/Control}');
    expect(selected()).toEqual(['One', 'Two']);
    expect(row('Two')).not.toHaveClass('active');
    // ⌘ does the same as Ctrl.
    await user.keyboard('{Meta>}{ArrowUp} {/Meta}');
    expect(selected()).toEqual(['One', 'Side', 'Two']);
    await user.keyboard('{Meta>} {/Meta}');
    expect(selected()).toEqual(['One', 'Two']);
    expect(activeRow()).toBe('Side');
    await user.keyboard('{Control>}{ArrowDown}{/Control}');
    // Escape goes to where the keyboard is.
    await user.keyboard('{Control>}{ArrowDown}{/Control}{Control>} {/Control}{Control>}{ArrowDown}{/Control}{Escape}');
    expect(selected()).toEqual(['Four']);
  });

  it.each([
    ['End', 'Five'],
    ['PageDown', 'Five'],
    ['Home', 'One'],
    ['PageUp', 'One'],
  ])('keeps the selection when Ctrl+%s moves far', async (key, subject) => {
    const { user } = await open();
    await select(user, 'Two', 'Three');
    await user.keyboard(`{Control>}{${key}}{/Control}`);
    expect(selected()).toEqual(['Two', 'Three']);
    expect(activeRow()).toBe(subject);
    await user.keyboard('{Control>} {/Control}');
    expect(selected()).toHaveLength(3);
  });

  it('leaves Ctrl+A alone', async () => {
    const { user } = await open();
    await user.click(row('Two'));
    await user.keyboard('{Control>}a{/Control}');
    expect(selected()).toEqual(['Two']);
  });

  it('takes up to 200, and keeps the selection when more are asked for', async () => {
    const id = (i: number) => i.toString(16).padStart(40, '0');
    const long = Array.from({ length: 250 }, (_, i) => commit({ oid: id(i), parents: [id(i + 1)], subject: `Commit ${i}` }));
    const { user } = await open({ list: () => long, repo: { head: { ...head, oid: id(0) }, refs: [] } });
    await user.click(row('Commit 0'));
    await user.keyboard('{Shift>}{End}{/Shift}');
    expect(await screen.findByText('You can select up to 200 commits.')).toBeInTheDocument();
    expect(selected()).toEqual(['Commit 0']);
    expect(activeRow()).toBe('Commit 0');
  });
});

describe('the panel for several commits', () => {
  it('lists them newest first, and takes them out until one is left', async () => {
    const { user } = await open();
    await select(user, 'Four', 'One', 'Two');
    expect(within(panel()).getByRole('heading')).toHaveTextContent('3 commits selected');
    const items = () => within(within(panel()).getByRole('list')).getAllByRole('listitem').map((item) => item.querySelector('.row-name')!.textContent);
    expect(items()).toEqual(['One', 'Two', 'Four']);
    expect(within(panel()).getByText(OID('4').slice(0, 7))).toBeInTheDocument();

    await user.click(within(panel()).getByRole('button', { name: `Take “Two” (${OID('2').slice(0, 7)}) out of the selection` }));
    expect(items()).toEqual(['One', 'Four']);
    expect(selected()).toEqual(['One', 'Four']);
    expect(document.activeElement).toHaveAccessibleName(/Take “Four”/);
    await user.click(document.activeElement as HTMLElement);
    const details = await screen.findByRole('complementary', { name: 'Commit details' });
    expect(within(details).getByRole('heading', { level: 2 })).toHaveTextContent('One');
    expect(selected()).toEqual(['One']);
    expect(listbox()).toHaveFocus();
  });

  it('closes like the details of one', async () => {
    const { user } = await open();
    await select(user, 'Four', 'One');
    await user.click(within(panel()).getByRole('button', { name: 'Close details' }));
    expect(selected()).toEqual([]);
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it.each<[string, string[], string[], string[]]>([
    ['commits of the branch', ['Two', 'Four'], ['Combine into one', 'Revert these commits', 'Compare the two'], ['“main” already has these, so there’s nothing to copy.']],
    ['one from elsewhere alone with one of the branch', ['Side', 'Two'], ['Compare the two'], [
      'Some of these are in “main” and some aren’t, so they can’t be reverted or copied together.',
      'Only commits that are all in “main” can be combined.',
    ]],
    ['the first commit too', ['Five', 'Three', 'One'], ['Combine into one', 'Revert these commits'], ['“main” already has these, so there’s nothing to copy.']],
  ])('offers what fits %s, and says why not the rest', async (_name, subjects, actions, reasons) => {
    const { user } = await open();
    await select(user, ...subjects);
    expect(buttons()).toEqual([...actions, 'Copy their IDs']);
    expect(hints()).toEqual(reasons);
  });

  it('copies commits that aren’t in the branch', async () => {
    const list = [one('1', 'One', '2'), one('8', 'Newer side', '9'), one('9', 'Side', '2'), one('2', 'Two', null)];
    const { user } = await open({ list: () => list });
    await select(user, 'Newer side', 'Side');
    expect(buttons()).toEqual(['Copy to main', 'Compare the two', 'Copy their IDs']);
    expect(hints()).toEqual(['These aren’t in “main”, so they can’t be combined or reverted.']);
  });

  it('doesn’t copy a merge together with others', async () => {
    const list = [
      one('1', 'One', '2'),
      commit({ oid: OID('8'), parents: [OID('9'), OID('2')], subject: 'Merge main' }),
      one('9', 'Side', '2'),
      one('2', 'Two', null),
    ];
    const { user } = await open({ list: () => list });
    await select(user, 'Merge main', 'Side');
    expect(buttons()).toEqual(['Compare the two', 'Copy their IDs']);
    expect(hints()).toEqual(['These aren’t in “main”, so they can’t be combined or reverted.', '“Merge main” is a merge, so these can’t be copied.']);
  });

  it('names the merge, and what can’t be edited', async () => {
    const list = [
      one('1', 'One', '2'),
      commit({ oid: OID('2'), parents: [OID('3'), OID('9')], subject: 'Merge side' }),
      one('3', 'Three', '4'),
      one('9', 'Side', '4'),
      one('4', 'Four', null),
    ];
    const { user } = await open({ list: () => list });
    await select(user, 'Merge side', 'One');
    expect(buttons()).toEqual(['Revert these commits', 'Compare the two', 'Copy their IDs']);
    expect(hints()).toEqual(['“main” already has these, so there’s nothing to copy.', '“Merge side” is a merge, so these can’t be combined.']);
    await select(user, 'One', 'Three');
    expect(hints()[1]).toBe('Combining “Three” isn’t possible. This commit can’t be edited, because there’s a merge after it.');
  });

  it('can’t combine what’s more than 100 commits back', async () => {
    const id = (i: number) => i.toString(16).padStart(40, '0');
    const long = Array.from({ length: 150 }, (_, i) => commit({ oid: id(i), parents: [id(i + 1)], subject: `Commit ${i}` }));
    const { user } = await open({ list: () => long, repo: { head: { ...head, oid: id(0) }, refs: [] } });
    await user.click(row('Commit 0'));
    fireEvent.scroll(listbox(), { target: { scrollTop: 110 * 30 } });
    await ctrlClick(user, 'Commit 110');
    expect(buttons()).not.toContain('Combine into one');
    expect(hints()).toContain('Combining “Commit 110” isn’t possible. This commit is too far back to edit. GitPlex can edit the latest 100.');
  });

  it('mentions the hint only to beginners, and names the key of the platform', async () => {
    const { user } = await open();
    await user.click(row('One'));
    expect(await screen.findByText('Hold Ctrl or Shift and click to select several commits.')).toBeInTheDocument();
    cleanup();
    vi.stubGlobal('navigator', Object.create(navigator, { platform: { value: 'MacIntel' } }));
    try {
      const mac = await open();
      await mac.user.click(row('One'));
      expect(await screen.findByText('Hold ⌘ or Shift and click to select several commits.')).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
    cleanup();
    const expert = await open({ mode: 'expert' });
    await expert.user.click(row('One'));
    await screen.findByText('More actions');
    expect(screen.queryByText(/click to select several/)).not.toBeInTheDocument();
  });

  it('has nothing for axe to complain about', async () => {
    const { user } = await open();
    await select(user, 'Side', 'Two');
    await user.keyboard('{Control>}{ArrowDown}{/Control}');
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(violations).toEqual([]);
  });
});

/** Right-clicks, and chooses an entry: as VS Code would, through the check of the command. */
function choose(host: FakeHost, element: Element, action: MenuAction) {
  fireEvent.contextMenu(element);
  const context = contextOf(element);
  expect(menuFor(context, 'gitplex.graph'), `the menu has ${action}`).toContain(action);
  (document.activeElement as HTMLElement | null)?.blur();
  send(host, action, { ...context, webview: 'gitplex.graph' });
}

function send(host: FakeHost, action: MenuAction, argument: unknown) {
  const click = parseMenuArgument(action, argument)!;
  act(() => host.send({ kind: 'menu', action: action as ViewMenuAction, target: click.target }));
}

const DOING = ['plan', 'execute', 'openCompare', 'copyIds'];
async function settle(host: FakeHost) {
  const done = () => host.requests.filter(({ method }) => DOING.includes(method));
  await waitFor(() => expect(done().length).toBeGreaterThan(0));
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  return done();
}

const editorOrder = () =>
  within(screen.getByRole('dialog'))
    .getAllByRole('combobox', { name: /What to do with/ })
    .map((element) => `${element.getAttribute('aria-label')!.replace('What to do with ', '')} ${(element as HTMLSelectElement).value}`);

describe('what is done with several commits', () => {
  const cases: [string, MenuAction, string, string[], object][] = [
    ['the latest ones', 'commits.combine', 'Combine into one', ['One', 'Two', 'Three'], { type: 'combineCommits', commit: OID('3'), message: 'Three\n\nAbout Three.\n\n- Two\n- One' }],
    [
      'ones with a gap',
      'commits.combine',
      'Combine into one',
      ['Two', 'Four'],
      {
        type: 'rebase',
        base: OID('5'),
        items: [
          { commit: OID('4'), action: 'reword', message: 'Four\n\nAbout Four.\n\n- Two\n  About Two.' },
          { commit: OID('2'), action: 'fixup' },
          { commit: OID('3'), action: 'pick' },
          { commit: OID('1'), action: 'pick' },
        ],
      },
    ],
    ['any', 'commits.revert', 'Revert these commits', ['Four', 'Two'], { type: 'revertCommits', commits: [OID('2'), OID('4')] }],
  ];

  it.each(cases)('asks for the same from the button and the menu: %s with %s', async (_name, action, button, subjects, operation) => {
    const first = await open();
    await select(first.user, ...subjects);
    await first.user.click(within(panel()).getByRole('button', { name: button }));
    const expected = await settle(first.host);
    expect(expected[0]).toEqual({ method: 'plan', params: { operation } });
    cleanup();

    const { host, user } = await open();
    await select(user, ...subjects);
    choose(host, row(subjects[0]!), action);
    expect(await settle(host)).toEqual(expected);
    expect(selected().sort()).toEqual([...subjects].sort());
  });

  it('copies commits from the button and the menu alike', async () => {
    const list = [one('1', 'One', '2'), one('8', 'Newer side', '9'), one('9', 'Side', '2'), one('2', 'Two', null)];
    const operation = { type: 'copyCommits', commits: [OID('8'), OID('9')] };
    const first = await open({ list: () => list });
    await select(first.user, 'Side', 'Newer side');
    await first.user.click(within(panel()).getByRole('button', { name: 'Copy to main' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getAllByRole('checkbox', { name: /side/i }).map((box) => (box as HTMLInputElement).checked)).toEqual([true, true]);
    const expected = await settle(first.host);
    expect(expected[0]).toEqual({ method: 'plan', params: { operation } });
    cleanup();
    const { host, user } = await open({ list: () => list });
    await select(user, 'Side', 'Newer side');
    choose(host, row('Side'), 'commits.copy');
    expect(await settle(host)).toEqual(expected);
  });

  it('compares two, with the older one first', async () => {
    const first = await open();
    await select(first.user, 'Two', 'Four');
    await first.user.click(within(panel()).getByRole('button', { name: 'Compare the two' }));
    const expected = await settle(first.host);
    expect(expected).toEqual([{ method: 'openCompare', params: { left: OID('4'), right: OID('2') } }]);
    cleanup();
    const { host, user } = await open();
    await select(user, 'Four', 'Two');
    choose(host, row('Two'), 'commits.compare');
    expect(await settle(host)).toEqual(expected);
  });

  it('copies the IDs newest first, and the menu has the same ones for the host', async () => {
    const { host, user } = await open();
    await select(user, 'Four', 'One', 'Two');
    await user.click(within(panel()).getByRole('button', { name: 'Copy their IDs' }));
    const ids = [OID('1'), OID('2'), OID('4')];
    await waitFor(() => expect(host.sent('copyIds')).toEqual([{ commits: ids }]));
    const context = { ...contextOf(row('Four')), webview: 'gitplex.graph' };
    expect(parseMenuArgument('commits.copyIds', context)!.target).toEqual({ commits: ids });
  });

  it('opens the editor as asked, ready to change', async () => {
    const { user } = await open();
    await select(user, 'Four', 'Two');
    await user.click(within(panel()).getByRole('button', { name: 'Combine into one' }));
    await screen.findByRole('dialog');
    // Newest on top.
    expect(editorOrder()).toEqual(['One pick', 'Three pick', 'Two fixup', 'Four reword']);
    expect(screen.getByRole('textbox', { name: 'New message for Four' })).toHaveValue('Four\n\nAbout Four.\n\n- Two\n  About Two.');
  });

  it('reads at most four messages at a time, and opens nothing when one fails', async () => {
    const id = (i: number) => i.toString(16).padStart(40, '0');
    const long = Array.from({ length: 12 }, (_, i) => commit({ oid: id(i), parents: [id(i + 1)], subject: `Commit ${i}` }));
    let open_ = 0;
    let most = 0;
    let asked = 0;
    const { host, user } = await open({
      list: () => long,
      repo: { head: { ...head, oid: id(0) }, refs: [] },
      handlers: {
        getCommit: async ({ oid }: { oid: string }) => {
          most = Math.max(most, ++open_);
          asked++;
          await new Promise((resolve) => setTimeout(resolve, 10));
          open_--;
          if (oid === id(1)) throw new Error('Bad object.');
          return { ...long.find((c) => c.oid === oid)!, body: '', files: [], published: false, signature: null, inHead: true };
        },
      },
    });
    await user.click(row('Commit 1'));
    await shiftClick(user, 'Commit 10');
    asked = most = 0;
    await user.click(within(panel()).getByRole('button', { name: 'Combine into one' }));
    expect(await screen.findByText('Bad object.')).toBeInTheDocument();
    expect(asked).toBe(10);
    expect(most).toBe(4);
    expect(host.sent('plan')).toEqual([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens nothing when something else was started while the messages were read', async () => {
    let answer = () => {};
    const { host, user } = await open({
      handlers: {
        getCommit: ({ oid }: { oid: string }) =>
          new Promise((resolve) => {
            answer = () => resolve({ ...commits.find((c) => c.oid === oid)!, body: '', files: [], published: false, signature: null, inHead: true });
          }),
        execute: () => new Promise(() => {}),
      },
    });
    await select(user, 'One', 'Two');
    await user.click(within(panel()).getByRole('button', { name: 'Combine into one' }));
    await user.click(within(panel()).getByRole('button', { name: 'Revert these commits' }));
    await screen.findByRole('dialog');
    await act(async () => answer());
    await settle(host);
    expect(host.sent('plan').map(({ operation }) => operation.type)).toEqual(['revertCommits']);
  });

  it('opens nothing while something runs that was started without a dialog in the meantime', async () => {
    const answers: (() => void)[] = [];
    const { host, user } = await open({
      handlers: {
        getCommit: ({ oid }: { oid: string }) =>
          new Promise((resolve) => {
            answers.push(() => resolve({ ...commits.find((c) => c.oid === oid)!, body: '', files: [], published: false, signature: null, inHead: true }));
          }),
        execute: () => new Promise(() => {}),
      },
    });
    await select(user, 'One', 'Two');
    await user.click(within(panel()).getByRole('button', { name: 'Combine into one' }));
    send(host, 'commit.revert', { ...contextOf(row('Three')), webview: 'gitplex.graph' });
    await waitFor(() => expect(host.executed()).toHaveLength(1));
    await act(async () => answers.forEach((answer) => answer()));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each<[MenuAction, string[], string]>([
    ['commits.revert', [OID('1'), OID('7')], 'Those commits aren’t shown anymore.'],
    ['commits.copy', [OID('1'), OID('2')], 'That isn’t possible for these commits anymore.'],
  ])('says why %s doesn’t work anymore', async (action, list, message) => {
    const { host } = await open();
    send(host, action, { gitplexRoot: '/project', webview: 'gitplex.graph', webviewSection: 'commits', gitplexCommits: list });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(host.sent('plan')).toEqual([]);
  });

  it('starts nothing that changes something while something runs', async () => {
    const { host, user } = await open({ handlers: { execute: () => new Promise(() => {}) } });
    await select(user, 'One', 'Two');
    const context = { ...contextOf(row('One')), webview: 'gitplex.graph' };
    // One that runs without a dialog, so that the menu is still listened to.
    send(host, 'commit.revert', { ...contextOf(row('Three')), webview: 'gitplex.graph' });
    await waitFor(() => expect(host.executed()).toHaveLength(1));
    expect(within(panel()).getByRole('button', { name: 'Combine into one' })).toBeDisabled();
    expect(within(panel()).getByRole('button', { name: 'Copy their IDs' })).toBeEnabled();
    send(host, 'commits.revert', context);
    send(host, 'commits.compare', context);
    await waitFor(() => expect(host.sent('openCompare')).toHaveLength(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('the menu with several selected', () => {
  it('is the one of the selection on its rows, and nothing of one commit comes through', async () => {
    const { user } = await open();
    await select(user, 'Two', 'Four');
    for (const element of [row('Two'), row('Four')]) {
      const context = contextOf(element);
      expect(menuFor(context, 'gitplex.graph')).toEqual(['commits.combine', 'commits.revert', 'commits.compare', 'commits.copyIds']);
      expect(Object.keys(context).sort()).toEqual([
        'gitplexCanCombine',
        'gitplexCanCopy',
        'gitplexCanRevert',
        'gitplexCommits',
        'gitplexRoot',
        'gitplexTwo',
        'preventDefaultContextMenuItems',
        'webviewSection',
      ]);
      expect(element.getAttribute('data-vscode-context')).not.toContain(OID('2'));
    }
    expect(contextOf(listbox())).toMatchObject({ webviewSection: 'commits', gitplexCommits: [OID('2'), OID('4')] });
    expect(contextOf(row('Three'))).toMatchObject({ webviewSection: 'commit', gitplexCommit: OID('3') });
    expect(menuFor(contextOf(row('Three')), 'gitplex.graph')).toContain('commit.changeMessage');
  });

  it('keeps the selection on a selected row, and selects only another one', async () => {
    const { user } = await open();
    await select(user, 'Two', 'Four');
    fireEvent.contextMenu(row('Two'), { button: 2 });
    expect(selected()).toEqual(['Two', 'Four']);
    fireEvent.contextMenu(row('Three'), { button: 2 });
    expect(selected()).toEqual(['Three']);
    expect(contextOf(listbox())).not.toHaveProperty('gitplexCommits');
  });

  it('shows the label’s menu on a label, and keeps the selection when its row is part of it', async () => {
    const { user } = await open();
    await select(user, 'Two', 'Four');
    const label = within(listbox()).getByTitle('v1');
    fireEvent.contextMenu(label, { button: 2 });
    expect(menuFor(contextOf(label), 'gitplex.graph')).toEqual(['tag.newBranch', 'tag.delete', 'tag.copyName']);
    expect(selected()).toEqual(['Two', 'Four']);
    fireEvent.contextMenu(within(listbox()).getByTitle('side'), { button: 2 });
    expect(selected()).toEqual(['Side']);
  });

  it('opens at the active row from the keyboard', async () => {
    const { user } = await open();
    await select(user, 'Two', 'Four');
    const shown: EventTarget[] = [];
    const listen = (event: MouseEvent) => void (event.defaultPrevented || shown.push(event.target!));
    window.addEventListener('contextmenu', listen);
    try {
      fireEvent.contextMenu(listbox(), { button: 0 });
    } finally {
      window.removeEventListener('contextmenu', listen);
    }
    expect(shown).toEqual([row('Four')]);
    expect(selected()).toEqual(['Two', 'Four']);
  });
});

describe('a selection and what changes around it', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('loses the commits that are gone, and they don’t come back selected', async () => {
    let list = commits;
    const { host, user } = await open({ list: () => list });
    await select(user, 'One', 'Two', 'Four');
    const moved = async (next: CommitSummary[], oid: string) => {
      list = next;
      host.update(ready({ refs: [local('main', { oid: OID(oid) })], head: { ...head, oid: OID(oid) } }));
      await waitFor(() => expect(within(listbox()).getAllByRole('option')).toHaveLength(next.length));
    };
    await moved(commits.slice(2), '2');
    expect(selected()).toEqual(['Two', 'Four']);
    expect(within(panel()).getByRole('heading')).toHaveTextContent('2 commits selected');
    await moved(commits, '1');
    expect(selected()).toEqual(['Two', 'Four']);
    await moved(commits.slice(3), '3');
    expect(await screen.findByRole('complementary', { name: 'Commit details' })).toHaveTextContent('Four');
    await moved(commits.slice(5), '5');
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('starts over with another filter', async () => {
    const { user } = await open();
    await select(user, 'Two', 'Four');
    await user.click(screen.getByRole('button', { name: 'Branches: all' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Show' }));
    expect(selected()).toEqual([]);
  });

  it('starts over in search results and back, and works there', async () => {
    const found = [commits[1]!, commit({ oid: OID('e'), subject: 'Long ago' })];
    const { host, user } = await open({ handlers: { searchHistory: () => ({ commits: found, hasMore: false }) } });
    await select(user, 'Two', 'Four');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'Text in files');
    await user.type(screen.getByLabelText('Find commits'), 'x{Enter}');
    await waitFor(() => expect(screen.getByText('Long ago')).toBeInTheDocument());
    expect(selected()).toEqual([]);
    await select(user, 'Side', 'Long ago');
    // Nobody knows where the old one is, so copying is left to the planner.
    expect(buttons()).toEqual(['Copy to main', 'Compare the two', 'Copy their IDs']);
    expect(hints()).toEqual(['“Side” isn’t in “main”, so these can’t be combined or reverted.']);
    await select(user, 'Long ago');
    await user.click(screen.getByRole('button', { name: 'Back to the graph' }));
    expect(selected()).toEqual([]);

    await user.type(screen.getByLabelText('Find commits'), '{Enter}');
    await waitFor(() => expect(screen.getByText('Long ago')).toBeInTheDocument());
    await select(user, 'Side', 'Long ago');
    await user.click(screen.getByRole('button', { name: 'Back to the graph' }));
    expect(selected()).toEqual([]);
    expect(host.sent('plan')).toEqual([]);
  });

  it.each<[string, string[], OperationRequest]>([
    ['all since one', ['One', 'Three', 'Two'], { type: 'combineCommits', commit: OID('3'), message: 'Three\n\nAbout Three.\n\n- Two\n- One' }],
    ['some', ['Three', 'One'], {
      type: 'rebase',
      base: OID('4'),
      items: [
        { commit: OID('3'), action: 'reword', message: 'Three\n\nAbout Three.\n\n- One\n  About One.' },
        { commit: OID('1'), action: 'fixup' },
        { commit: OID('2'), action: 'pick' },
      ],
    }],
  ])('combines %s in the order of the history, whatever the order of the search results', async (_name, subjects, operation) => {
    // By date, which isn’t the order of the history after commits were moved.
    const found = subjects.map((subject) => commits.find((one) => one.subject === subject)!);
    const { host, user } = await open({ handlers: { searchHistory: () => ({ commits: found, hasMore: false }) } });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'Text in files');
    await user.type(screen.getByLabelText('Find commits'), 'x{Enter}');
    await screen.findByRole('listbox', { name: 'Commits found' });
    await select(user, ...subjects);
    await user.click(within(panel()).getByRole('button', { name: 'Combine into one' }));
    await settle(host);
    expect(host.sent('plan')[0]!.operation).toEqual(operation);
  });

  it('doesn’t blame a merge for a commit of another branch, with only the main line shown', async () => {
    const list = [
      one('1', 'One', '2'),
      commit({ oid: OID('2'), parents: [OID('3'), OID('8')], subject: 'Merge' }),
      one('9', 'Side', '3'),
      one('3', 'Three', null),
    ];
    const { user } = await open({ mode: 'expert', list: () => list });
    await user.click(screen.getByRole('button', { name: 'Branches: all' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByRole('checkbox', { name: /main line/i }));
    await user.click(dialog.getByRole('button', { name: 'Show' }));
    await waitFor(() => expect(row('Side')).toBeInTheDocument());
    await select(user, 'One', 'Side');
    expect(hints().join(' ')).not.toContain('there’s a merge after it');
  });

  it('offers revert and copy when it isn’t known whether the branch has them', async () => {
    const found = [commit({ oid: OID('d'), subject: 'Older' }), commit({ oid: OID('e'), subject: 'Long ago' })];
    const { user } = await open({ handlers: { searchHistory: () => ({ commits: found, hasMore: false }) } });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'Text in files');
    await user.type(screen.getByLabelText('Find commits'), 'x{Enter}');
    await waitFor(() => expect(screen.getByText('Long ago')).toBeInTheDocument());
    await select(user, 'Older', 'Long ago');
    expect(buttons()).toEqual(['Revert these commits', 'Copy to main', 'Compare the two', 'Copy their IDs']);
    expect(hints()).toEqual(['GitPlex can’t tell from here whether these can be combined. Select them in the full graph for that.']);
  });

  it('keeps one selected commit when the search for more is closed, as before', async () => {
    const { user } = await open({ handlers: { searchHistory: () => ({ commits, hasMore: false }) } });
    await user.click(row('Two'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Search in' }), 'Text in files');
    await user.type(screen.getByLabelText('Find commits'), 'x{Enter}');
    await waitFor(() => expect(screen.getByRole('listbox', { name: 'Commits found' })).toBeInTheDocument());
    expect(selected()).toEqual(['Two']);
    await user.click(screen.getByRole('button', { name: 'Back to the graph' }));
    expect(selected()).toEqual(['Two']);
  });

  it('starts over for the history of a file or lines that are asked for', async () => {
    const { host, user } = await open({ handlers: { searchHistory: () => ({ commits, hasMore: false }) } });
    await select(user, 'Two', 'Four');
    act(() => host.send({ kind: 'show', target: { file: 'a.ts' } }));
    await waitFor(() => expect(screen.getByRole('listbox', { name: 'Commits found' })).toBeInTheDocument());
    expect(selected()).toEqual([]);
    act(() => host.send({ kind: 'show', target: { commit: OID('3') } }));
    await waitFor(() => expect(screen.getByRole('listbox', { name: 'Commits' })).toBeInTheDocument());
    expect(selected()).toEqual(['Three']);
  });
});
