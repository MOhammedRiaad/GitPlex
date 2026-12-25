import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { FileChange } from '../../src/shared/types';
import { App } from '../../webview/src/App';
import { agreeable, FakeHost, plan, ready, show } from './fakeHost';

const files = Array.from({ length: 1201 }, (_, index): FileChange => ({ path: `f${index}.txt`, kind: 'modified' }));
const inList = (list: HTMLElement) => within(list).getAllByRole('listitem').length;

it('shows a very long list of changes in parts, but works on all of them', { timeout: 60_000 }, async () => {
  const host = new FakeHost({ ...agreeable, getState: () => ready({ unstaged: files }) });
  const user = show(<App view="sidebar" />, host);
  const list = (await screen.findByTitle('f0.txt')).closest('ul')!;
  expect(inList(list)).toBe(501);
  expect(within(list).getByText('701 not shown')).toBeInTheDocument();
  await user.click(within(list).getByRole('button', { name: 'Show 500 more' }));
  await user.click(within(list).getByRole('button', { name: 'Show 201 more' }));
  expect(inList(list)).toBe(1201);
  expect(within(list).queryByRole('button', { name: /^Show \d+ more/ })).toBeNull();

  // The list can get shorter again.
  host.update(ready({ unstaged: files.slice(0, 3) }));
  expect(inList(list)).toBe(3);
  host.update(ready({ unstaged: files }));
  await user.click(screen.getByRole('button', { name: 'Stage all' }));
  expect(host.sent('plan').at(-1)!.operation).toMatchObject({ type: 'stage', paths: files.map(({ path }) => path) });
});

it('shows the first files of a long preview', async () => {
  const paths = files.map(({ path }) => path);
  const host = new FakeHost({
    ...agreeable,
    getState: () => ready({ unstaged: files.slice(0, 2) }),
    plan: () => ({ ok: true, plan: plan({ files: { heading: 'Files that change', paths } }), needsConfirm: true }),
  });
  const user = show(<App view="sidebar" />, host);
  await user.click(await screen.findByRole('button', { name: 'Stage all' }));
  const list = await screen.findByRole('list', { name: 'Files that change' });
  expect(inList(list)).toBe(501);
  await user.click(within(list).getByRole('button', { name: 'Show 500 more' }));
  expect(inList(list)).toBe(1001);
});
