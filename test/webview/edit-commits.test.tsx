import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Result } from '../../src/shared/protocol';
import type { CommitSummary, OperationRequest, RepoState } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { action } from '../../webview/src/lib/actions';
import { whyNotEditable } from '../../webview/src/lib/history';
import { placeFor } from '../../webview/src/lib/useDragOrder';
import { commit, repoState } from '../helpers/state';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

type Rebase = Extract<OperationRequest, { type: 'rebase' }>;

const id = (number: number) => number.toString(16).padStart(40, '0');
/** A line of commits, newest first. Number 1 is the first of the project. */
const line = (count: number): CommitSummary[] =>
  Array.from({ length: count }, (_, index) => {
    const number = count - index;
    return commit({ oid: id(number), parents: number === 1 ? [] : [id(number - 1)], subject: `Commit ${number}` });
  });

const head = (oid: string | null) => ({ ...repoState().head, oid, upstream: null });

async function open({
  commits = line(3),
  view = 'graph',
  state = {},
  editable,
  handlers = {},
}: {
  commits?: CommitSummary[];
  view?: 'graph' | 'sidebar';
  state?: Partial<RepoState>;
  editable?: Result<'getEditableCommits'>;
  handlers?: ConstructorParameters<typeof FakeHost>[0];
} = {}) {
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ head: head(commits[0]?.oid ?? null), refs: [], ...state }),
    getLog: () => ({ commits, hasMore: false }),
    getCommit: ({ oid }) => ({ ...commits.find((item) => item.oid === oid)!, body: '', files: [], published: false, signature: null, inHead: true }),
    getEditableCommits: () => editable ?? { commits, stop: null },
    plan: () => ({ ok: true, plan: plan(), needsConfirm: false }),
    ...handlers,
  });
  const user = show(<App view={view} />, host);
  if (view === 'graph') await screen.findByRole('button', { name: 'Edit commits' });
  else await screen.findByRole('button', { name: 'Find an action' });
  return { host, user };
}

type Open = Awaited<ReturnType<typeof open>>;

async function editor(options: Parameters<typeof open>[0] = {}) {
  const result = await open(options);
  await result.user.click(screen.getByRole('button', { name: 'Edit commits' }));
  return { ...result, ...(await inDialog(result)) };
}

async function inDialog({ host, user }: Open) {
  const dialog = within(await screen.findByRole('dialog'));
  const order = () => dialog.getAllByRole('combobox').map((select) => select.getAttribute('aria-label')!.replace('What to do with ', ''));
  const submit = async () => {
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Do it now' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Do it now' }));
    await waitFor(() => expect(host.executed()).toHaveLength(1));
    return host.executed()[0] as Rebase;
  };
  return { dialog, order, submit };
}

const items = (...numbers: number[]) => numbers.map((number) => ({ commit: id(number), action: 'pick' as const }));

describe('the “Edit commits” button', () => {
  it('opens the latest commits with nothing selected, and sends what was changed', async () => {
    const { host, user, order, submit, dialog } = await editor();
    expect(host.sent('getEditableCommits')).toEqual([{}]);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
    expect(dialog.queryByRole('button', { name: /older/ })).not.toBeInTheDocument();
    expect(dialog.queryByText(/can’t be edited here|older commits/)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Move Commit 2 up' }));
    expect(await submit()).toEqual({ type: 'rebase', base: null, items: items(1, 3, 2) });
  });

  it('works while only some branches are shown', async () => {
    const commits = line(3);
    const elsewhere = commit({ oid: id(99), parents: [], subject: 'Elsewhere' });
    const { user } = await open({
      commits,
      handlers: { getLog: ({ refs }) => ({ commits: refs ? [elsewhere] : commits, hasMore: false }) },
    });
    await user.click(screen.getByRole('button', { name: /^Branches: / }));
    await user.click(screen.getByRole('radio', { name: 'The current branch and its remote branch' }));
    await user.click(screen.getByRole('button', { name: 'Show' }));
    await screen.findByText('Elsewhere');
    await user.click(screen.getByRole('button', { name: 'Edit commits' }));
    expect(within(await screen.findByRole('dialog')).getAllByRole('combobox')).toHaveLength(3);
  });

  it('works while search results are shown', async () => {
    const { user } = await open({ handlers: { searchHistory: () => ({ commits: [commit({ oid: id(99), subject: 'Found' })], hasMore: false }) } });
    await user.selectOptions(screen.getByLabelText('Search in'), 'file');
    await user.type(screen.getByLabelText('Find commits'), 'a.txt{Enter}');
    await screen.findByText('Found');
    await user.click(screen.getByRole('button', { name: 'Edit commits' }));
    expect(within(await screen.findByRole('dialog')).getAllByRole('combobox')).toHaveLength(3);
  });

  it.each([
    ['there are no commits', { commits: [], state: { refs: [{ kind: 'local' as const, name: 'x', fullName: 'refs/heads/x', oid: id(1) }] }, handlers: { getLog: () => ({ commits: line(1), hasMore: false }) } }, 'There are no commits to edit yet. Make your first commit first.'],
    ['a rebase is under way', { state: { inProgress: 'rebase' as const } }, 'Finish or abort the rebase first.'],
    ['a merge is under way', { state: { inProgress: 'merge' as const } }, 'Finish or abort the merge first.'],
    ['the latest commit is a merge', { editable: { commits: [], stop: 'merge' as const, merge: 'M' } }, 'Your latest commit is a merge, and GitPlex can only edit commits that were made after one.'],
    ['a shallow copy has no more', { editable: { commits: [], stop: 'shallow' as const } }, 'This copy of the project doesn’t have older commits. Get the full history first.'],
    ['the host finds none', { editable: { commits: [], stop: null } }, 'There are no commits to edit yet.'],
  ])('says why when %s', async (_name, options, why) => {
    const { user } = await open(options);
    await user.click(screen.getByRole('button', { name: 'Edit commits' }));
    await waitFor(() => expect(document.querySelector('.notice-info .notice-text')).not.toBeNull());
    const said = [...document.querySelectorAll('.notice-info .notice-text p')].map((paragraph) => paragraph.textContent).join(' ');
    expect(said).toContain(why);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows an error when the commits can’t be read', async () => {
    const { user } = await open({
      handlers: {
        getEditableCommits: () => {
          throw new Error('Git went wrong.');
        },
      },
    });
    await user.click(screen.getByRole('button', { name: 'Edit commits' }));
    expect(await screen.findByText('Git went wrong.')).toBeInTheDocument();
  });

  it('asks only once while it waits', async () => {
    let answer!: (value: Result<'getEditableCommits'>) => void;
    const { host, user } = await open({ handlers: { getEditableCommits: () => new Promise((resolve) => (answer = resolve)) } });
    await user.click(screen.getByRole('button', { name: 'Edit commits' }));
    await user.click(screen.getByRole('button', { name: 'Edit commits' }));
    expect(host.sent('getEditableCommits')).toHaveLength(1);
    await act(async () => answer({ commits: line(2), stop: null }));
    expect(await screen.findAllByRole('dialog')).toHaveLength(1);
    // Afterwards it asks again.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Edit commits' }));
    expect(host.sent('getEditableCommits')).toHaveLength(2);
  });

  it('is what the sidebar action does too', async () => {
    const { host, user } = await open({ view: 'sidebar' });
    await user.click(screen.getByRole('button', { name: 'Find an action' }));
    await user.type(screen.getByRole('combobox'), 'reorder');
    await user.click(screen.getByRole('option', { name: /Change, reorder or combine/ }));
    const { order, submit, dialog } = await inDialog({ host, user });
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
    expect(host.sent('openGraph')).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Move Commit 3 down' }));
    expect((await submit()).items).toEqual(items(1, 3, 2));
    expect(action('editCommits')!.choose(repoState(), 'beginner')).toEqual({ kind: 'editCommits' });
  });
});

describe('older commits', () => {
  const many = line(45);

  it('come 20 at a time, without losing what was done', async () => {
    const { user, dialog, order, submit } = await editor({ commits: many, editable: { commits: many, stop: 'limit' } });
    expect(order()).toHaveLength(20);
    expect(dialog.queryByText(/These are the latest/)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Move Commit 45 down' }));
    await user.selectOptions(dialog.getByRole('combobox', { name: 'What to do with Commit 30' }), 'Change message');
    await user.clear(dialog.getByRole('textbox'));
    await user.type(dialog.getByRole('textbox'), 'Typed');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'What to do with Commit 29' }), 'Remove');

    const more = dialog.getByRole('button', { name: 'Show 20 older commits' });
    await user.click(more);
    expect(order()).toHaveLength(40);
    expect(order().slice(0, 2)).toEqual(['Commit 44', 'Commit 45']);
    expect(order().at(-1)).toBe('Commit 6');
    expect(dialog.getByRole('textbox')).toHaveValue('Typed');
    expect(dialog.getByRole('button', { name: 'Show 5 older commits' })).toBe(more);
    expect(more).toHaveFocus();
    // With the total, because a screen reader says nothing when the same words come again.
    expect(dialog.getByText('20 older commits added at the bottom. 40 are shown.')).toBeInTheDocument();
    await user.click(more);
    expect(order()).toHaveLength(45);
    expect(more).not.toBeInTheDocument();
    // The focus goes on to the first of those that came.
    expect(dialog.getByRole('combobox', { name: 'What to do with Commit 5' })).toHaveFocus();
    expect(dialog.getByText('5 older commits added at the bottom. 45 are shown.')).toBeInTheDocument();
    expect(dialog.getByText('These are the latest 45. Older ones can’t be edited here.')).toBeInTheDocument();

    const operation = await submit();
    expect(operation.base).toBeNull();
    expect(operation.items.map((item) => item.commit)).toEqual([...Array.from({ length: 43 }, (_, index) => id(index + 1)), id(45), id(44)]);
    expect(operation.items[29]).toEqual({ commit: id(30), action: 'reword', message: 'Typed' });
    expect(operation.items[28]).toEqual({ commit: id(29), action: 'drop' });
  });

  it('are built on the parent of the oldest one shown', async () => {
    const { user, dialog, host } = await editor({ commits: many });
    await waitFor(() => expect(host.sent('plan').at(-1)?.operation).toMatchObject({ base: id(25) }));
    await user.click(dialog.getByRole('button', { name: 'Show 20 older commits' }));
    await waitFor(() => expect(host.sent('plan').at(-1)?.operation).toMatchObject({ base: id(5) }));
  });

  it('don’t turn “nothing to change” into an error', async () => {
    const { user, dialog } = await editor({
      commits: many,
      handlers: { plan: () => ({ ok: false, problem: 'Nothing to change yet.' }) },
    });
    await user.click(dialog.getByRole('button', { name: 'Show 20 older commits' }));
    const problem = await dialog.findByText(/Nothing to change yet/);
    expect(problem.closest('.message')!.className).toContain('message-info');
  });

  it.each([
    [{ stop: 'merge' as const, merge: 'Merge search' }, 'The commit before these is a merge, “Merge search”. It and everything older can’t be edited here.'],
    [{ stop: 'shallow' as const }, 'This copy of the project doesn’t have older commits.'],
  ])('say why the list ends', async (end, text) => {
    const { dialog } = await editor({ editable: { commits: line(2), ...end } });
    expect(dialog.getByText(text)).toBeInTheDocument();
  });

  it('can’t move a single commit, and says what can be done', async () => {
    const { dialog } = await editor({ commits: line(1) });
    expect(dialog.getByText('You can change this commit’s message, or stop to change its files.')).toBeInTheDocument();
    expect(dialog.queryByTitle('Drag to move')).not.toBeInTheDocument();
  });

  it('has nothing an accessibility check finds', async () => {
    const { dialog } = await editor({ commits: many, editable: { commits: many, stop: 'limit' } });
    expect(dialog.getByText(/Drag commits to move them/)).toBeInTheDocument();
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });
});

describe('dragging', () => {
  afterEach(() => vi.restoreAllMocks());

  /** jsdom has no layout, so the rows get one: 30 pixels each, 4 apart. */
  async function rows(count = 3, options: Parameters<typeof open>[0] = {}) {
    const result = await editor({ commits: line(count), ...options });
    const list = result.dialog.getByRole('list', { name: 'Commits, newest first' });
    for (const [index, row] of [...list.children].entries()) {
      Object.defineProperties(row, { offsetTop: { value: index * 34, configurable: true }, offsetHeight: { value: 30, configurable: true } });
    }
    const handle = (number: number) =>
      list.querySelector<HTMLElement>(`[data-commit="${id(number)}"] .rebase-handle`)!;
    const row = (number: number) => handle(number).closest('li')!;
    const down = (number: number, extra = {}) => fireEvent.pointerDown(handle(number), { button: 0, pointerId: 1, clientY: rowMiddle(number, count), ...extra });
    const moveTo = (number: number, y: number, pointerId = 1) => fireEvent.pointerMove(handle(number), { pointerId, clientY: y });
    const up = (number: number, y: number, pointerId = 1) => fireEvent.pointerUp(handle(number), { pointerId, clientY: y });
    const drag = (number: number, y: number) => {
      down(number);
      moveTo(number, y);
      up(number, y);
    };
    return { ...result, list, handle, row, down, moveTo, up, drag };
  }
  const rowMiddle = (number: number, count: number) => (count - number) * 34 + 15;
  /** How far the rows that aren’t dragged have moved aside. */
  const room = (list: HTMLElement) => [...list.children].map((item) => (item.matches('.dragged') ? 'dragged' : (item as HTMLElement).style.getPropertyValue('--drag')));

  it('has a handle only for the pointer', async () => {
    const { handle } = await rows();
    expect(handle(3)).toHaveAttribute('aria-hidden', 'true');
    expect(handle(3)).toHaveAttribute('title', 'Drag to move');
    expect(handle(3)).not.toHaveAttribute('tabindex');
    expect(handle(3).querySelector('.codicon-gripper')).not.toBeNull();
  });

  it('shows where the row will land, and moves it once on release', async () => {
    const { list, row, down, moveTo, up, order, dialog, host, submit } = await rows();
    down(3);
    moveTo(3, 60);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
    expect(row(3)).toHaveClass('dragged');
    expect(row(3).style.getPropertyValue('--drag')).toBe('45px');
    expect(list).toHaveClass('dragging');
    expect(room(list)).toEqual(['dragged', '-34px', '']);
    await waitFor(() => expect(host.sent('plan')).toHaveLength(1));
    up(3, 60);
    expect(order()).toEqual(['Commit 2', 'Commit 3', 'Commit 1']);
    expect(list).not.toHaveClass('dragging');
    expect(room(list)).toEqual(['', '', '']);
    expect(dialog.getByText('Commit 3 is now 2 of 3.')).toBeInTheDocument();
    expect((await submit()).items).toEqual(items(1, 3, 2));
  });

  it('goes down and up to both ends, and no further than the list', async () => {
    const { list, row, down, moveTo, up, order } = await rows();
    down(3);
    moveTo(3, 500);
    expect(room(list)).toEqual(['dragged', '-34px', '-34px']);
    // The row stops at the last one.
    expect(row(3).style.getPropertyValue('--drag')).toBe('68px');
    up(3, 500);
    expect(order()).toEqual(['Commit 2', 'Commit 1', 'Commit 3']);
  });

  it('goes up to the top', async () => {
    const { list, row, down, moveTo, up, order, dialog } = await rows();
    down(1);
    moveTo(1, -500);
    expect(room(list)).toEqual(['34px', '34px', 'dragged']);
    expect(row(1).style.getPropertyValue('--drag')).toBe('-68px');
    up(1, -500);
    expect(order()).toEqual(['Commit 1', 'Commit 3', 'Commit 2']);
    expect(dialog.getByText('Commit 1 is now 1 of 3.')).toBeInTheDocument();
  });

  it('changes nothing when let go where it is', async () => {
    const { list, down, moveTo, up, order, dialog } = await rows();
    down(2);
    moveTo(2, 55);
    expect(room(list)).toEqual(['', 'dragged', '']);
    up(2, 55);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
    expect(dialog.queryByText(/is now/)).not.toBeInTheDocument();
  });

  it('is cancelled by Escape, which doesn’t reach the dialog or anyone else', async () => {
    const { list, handle, down, moveTo, up, order } = await rows();
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    // Without a drag, Escape is left alone.
    expect(fireEvent.keyDown(handle(3), { key: 'Escape' })).toBe(true);
    outside.mockClear();
    down(3);
    moveTo(3, 500);
    expect(fireEvent.keyDown(handle(3), { key: 'a' })).toBe(true);
    outside.mockClear();
    // False means that its default, closing the dialog, was prevented.
    expect(fireEvent.keyDown(handle(3), { key: 'Escape' })).toBe(false);
    expect(outside).not.toHaveBeenCalled();
    expect(list).not.toHaveClass('dragging');
    up(3, 500);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // While the key is held it comes again, and only a new press is meant for the dialog.
    for (let turn = 0; turn < 3; turn++) expect(fireEvent.keyDown(handle(3), { key: 'Escape', repeat: true })).toBe(false);
    expect(outside).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(handle(3), { key: 'Escape' })).toBe(true);
    expect(fireEvent.keyDown(handle(3), { key: 'Escape', repeat: true })).toBe(true);
    document.removeEventListener('keydown', outside);
  });

  it.each(['pointerCancel', 'lostPointerCapture'] as const)('is cancelled by %s', async (event) => {
    const { list, handle, down, moveTo, up, order } = await rows();
    down(3);
    moveTo(3, 500);
    fireEvent[event](handle(3), { pointerId: 2 });
    expect(list).toHaveClass('dragging');
    fireEvent[event](handle(3), { pointerId: 1 });
    expect(list).not.toHaveClass('dragging');
    up(3, 500);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
  });

  it('ignores other buttons and other pointers', async () => {
    const { list, down, moveTo, up, order } = await rows();
    down(3, { button: 2 });
    expect(list).not.toHaveClass('dragging');
    moveTo(3, 500);
    up(3, 500);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
    down(3);
    down(1, { pointerId: 2 });
    moveTo(3, 500, 2);
    up(3, 500, 2);
    expect(list).toHaveClass('dragging');
    expect(room(list)).toEqual(['dragged', '', '']);
    up(3, 15);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
  });

  it('captures the pointer, and gives it back', async () => {
    const { handle, down, moveTo } = await rows();
    const [capture, release] = [vi.fn(), vi.fn()];
    Object.assign(handle(3), { setPointerCapture: capture, releasePointerCapture: release, hasPointerCapture: () => true });
    down(3);
    expect(capture).toHaveBeenCalledWith(1);
    moveTo(3, 60);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(release).toHaveBeenCalledWith(1);
  });

  it('is cancelled when the commits change in another way', async () => {
    const { user, dialog, list, down, moveTo, up, order } = await rows();
    down(3);
    moveTo(3, 500);
    await user.selectOptions(dialog.getByRole('combobox', { name: 'What to do with Commit 2' }), 'Remove');
    expect(list).not.toHaveClass('dragging');
    up(3, 500);
    expect(order()).toEqual(['Commit 3', 'Commit 2', 'Commit 1']);
  });

  it('finds the place among commits that are drawn closer together', async () => {
    const { list, user, dialog, down, moveTo } = await rows();
    await user.selectOptions(dialog.getByRole('combobox', { name: 'What to do with Commit 2' }), 'Combine with the one below');
    Object.defineProperty(list.children[1]!, 'offsetTop', { value: 34, configurable: true });
    Object.defineProperty(list.children[2]!, 'offsetTop', { value: 64, configurable: true });
    down(3);
    // Below the middle of the last one, which is at 79 now.
    moveTo(3, 80);
    expect(room(list)).toEqual(['dragged', '-34px', '-34px']);
    moveTo(3, 78);
    expect(room(list)).toEqual(['dragged', '-34px', '']);
  });

  it('scrolls near the edges, until it’s let go', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => (frames.set(++next, callback), next));
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((frame) => void frames.delete(frame));
    const { list, row, down, moveTo, up } = await rows();
    let scrollTop = 0;
    Object.defineProperty(list, 'scrollTop', { get: () => scrollTop, set: (value: number) => (scrollTop = Math.max(0, Math.min(50, value))) });
    list.getBoundingClientRect = () => ({ top: 0, bottom: 200, height: 200 }) as DOMRect;
    const frame = () =>
      act(() => {
        const [entry] = frames;
        frames.delete(entry![0]);
        entry![1](0);
      });
    down(3);
    moveTo(3, 100);
    expect(frames.size).toBe(0);
    moveTo(3, 195);
    moveTo(3, 196);
    expect(frames.size).toBe(1);
    frame();
    expect(scrollTop).toBeGreaterThan(0);
    expect(row(3).style.getPropertyValue('--drag')).not.toBe('');
    for (let turn = 0; frames.size > 0 && turn < 20; turn++) frame();
    // It stops at the end of the list.
    expect([scrollTop, frames.size]).toEqual([50, 0]);
    moveTo(3, 1);
    frame();
    expect(scrollTop).toBeLessThan(50);
    expect(frames.size).toBe(1);
    up(3, 1);
    expect(cancel).toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it('stops everything when the dialog goes away', async () => {
    const { host, down } = await rows();
    const removed = vi.spyOn(window, 'removeEventListener');
    down(3);
    host.update({ status: 'loading' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(removed).toHaveBeenCalledWith('keydown', expect.any(Function), true);
    expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(true);
  });
});

describe('the place a row is dropped', () => {
  const middles = [15, 49, 83];

  it.each([
    [0, 0, 0],
    [0, 48, 0],
    [0, 50, 1],
    [0, 500, 2],
    [2, 0, 0],
    [2, 16, 1],
    [2, 500, 2],
    [1, 14, 0],
    [1, 60, 1],
    [1, 84, 2],
  ])('from %i at %i is %i', (from, y, to) => {
    expect(placeFor(middles, from, y)).toBe(to);
  });
});

describe('why a commit can’t be edited', () => {
  const commits = line(110);
  const why = (number: number, list = commits, from = id(110)) => whyNotEditable(list, from, id(number), 100);

  it('is nothing for the latest 100', () => {
    expect([why(110), why(11)]).toEqual([null, null]);
  });

  it('is that it’s too far back', () => {
    expect([why(10), why(1)]).toEqual(['too-far', 'too-far']);
    // It’s enough that 100 newer ones are loaded.
    expect(why(5, [...commits.slice(0, 100), commits[105]!])).toBe('too-far');
  });

  const merged = [
    commit({ oid: id(9), parents: [id(8)] }),
    commit({ oid: id(8), parents: [id(7), id(6)] }),
    commit({ oid: id(7), parents: [id(5)] }),
    commit({ oid: id(6), parents: [id(5)] }),
    commit({ oid: id(5), parents: [] }),
  ];

  it('is the merge itself, or a merge after it', () => {
    expect(why(8, merged, id(9))).toBe('merge');
    expect([why(7, merged, id(9)), why(6, merged, id(9)), why(5, merged, id(9))]).toEqual(['behind-merge', 'behind-merge', 'behind-merge']);
    expect(why(9, merged, id(9))).toBeNull();
  });

  it('isn’t guessed when the loaded commits don’t say', () => {
    expect(why(1, commits.slice(0, 5))).toBeNull();
    expect(why(7, merged.slice(2), id(9))).toBeNull();
    expect(why(7, merged, null as unknown as string)).toBeNull();
    // A chain that ends without it says nothing about merges.
    expect(why(6, [merged[2]!, merged[3]!, merged[4]!], id(7))).toBeNull();
  });

  it.each([
    ['a merge', merged, 'Newer merge', 'A merge can’t be edited.'],
    ['behind a merge', merged, 'Behind', 'This commit can’t be edited, because there’s a merge after it.'],
    ['too far back', commits, 'Commit 10', 'This commit is too far back to edit. GitPlex can edit the latest 100.'],
  ])('is said in the details of a commit that’s %s', async (_name, list, subject, text) => {
    const named = list === merged ? merged.map((item, index) => ({ ...item, subject: ['Top', 'Newer merge', 'Behind', 'Side', 'Root'][index]! })) : list;
    const { user } = await open({ commits: named });
    const row = () => within(screen.getByRole('listbox')).queryByText(subject);
    if (!row()) {
      screen.getByRole('listbox').scrollTop = 100 * 30;
      fireEvent.scroll(screen.getByRole('listbox'));
    }
    await user.click(row()!);
    expect(await screen.findByText(text)).toHaveClass('hint');
    expect(screen.queryByRole('button', { name: /Edit from here/ })).not.toBeInTheDocument();
  });

  it('isn’t said for a commit that can be edited, or that was only found by searching', async () => {
    const found = commit({ oid: id(99), parents: [id(98)], subject: 'Found' });
    const { user } = await open({
      commits: merged,
      handlers: {
        searchHistory: () => ({ commits: [found], hasMore: false }),
        getCommit: ({ oid }) => ({ ...(oid === found.oid ? found : merged[0]!), body: '', files: [], published: false, signature: null, inHead: true }),
      },
    });
    await user.selectOptions(screen.getByLabelText('Search in'), 'file');
    await user.type(screen.getByLabelText('Find commits'), 'a{Enter}');
    await user.click(await screen.findByText('Found'));
    await screen.findByRole('button', { name: 'Revert commit' });
    expect(screen.queryByText(/can’t be edited|too far back/)).not.toBeInTheDocument();
  });
});
