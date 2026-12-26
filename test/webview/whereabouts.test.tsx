import { screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import type { Whereabouts as Places, WhereaboutsBranch } from '../../src/shared/types';
import { describeMain, describeVersions, Whereabouts } from '../../webview/src/components/Whereabouts';
import { local, OID } from '../helpers/state';
import { FakeHost, show } from './fakeHost';

const branch = (more: Partial<WhereaboutsBranch> = {}): WhereaboutsBranch => ({ name: 'main', kind: 'local', state: 'has', commit: null, main: false, current: false, ...more });
const places = (more: Partial<Places> = {}): Places => ({ branches: [], versions: [], tags: 0, ...more });

describe('where a commit is', () => {
  const open = async (answer: Places | Error) => {
    const host = new FakeHost({
      getWhereabouts: () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    const user = show(<Whereabouts oid={OID('a')} refs={[local('main')]} />, host);
    expect(host.sent('getWhereabouts')).toEqual([]);
    await user.click(screen.getByText('Where is this commit?'));
    return { host, user };
  };

  it('is answered when someone asks, with a way to see copies', async () => {
    const { host, user } = await open(
      places({
        tags: 3,
        versions: ['v1.2', 'v1.3'],
        branches: [
          branch({ main: true, state: 'copy', commit: OID('b') }),
          branch({ name: 'work', current: true }),
          branch({ name: 'release', state: 'undone', commit: OID('c') }),
          ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => branch({ name, state: 'no' })),
        ],
      }),
    );
    const list = within(await screen.findByRole('list', { name: 'Branches and this commit' }));
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['mainHas a copyShow', 'workHas it (current branch)', 'releaseHad it, and took it backShow']);
    expect(screen.getByText('This change is in main, as a copy.')).toBeInTheDocument();
    expect(screen.getByText('The first version with it is v1.2, and 1 other tag has it too.')).toBeInTheDocument();
    expect(screen.getByText('Not in a, b, c, d, e and 2 more branches.')).toBeInTheDocument();
    expect(screen.queryByText(/can’t recognize it/)).toBeNull();
    await user.click(list.getByRole('button', { name: 'Show the copy on main' }));
    await user.click(list.getByRole('button', { name: 'Show what took it back on release' }));
    expect(host.sent('openGraph')).toEqual([{ target: { commit: OID('b') } }, { target: { commit: OID('c') } }]);
    expect(host.sent('getWhereabouts')).toEqual([{ oid: OID('a') }]);
    expect((await axe.run(document.body, { rules: { region: { enabled: false } } })).violations.map(({ id }) => id)).toEqual([]);
  });

  it('says what it can’t know, and what went wrong', async () => {
    await open(places({ branches: [branch({ main: true, state: 'no' }), branch({ name: 'x', state: 'no' }), branch({ name: 'y', state: 'no' })] }));
    expect(await screen.findByText('Not in x or y.')).toBeInTheDocument();
    expect(screen.getByText(/combined with other commits/)).toBeInTheDocument();
    document.body.innerHTML = '';
    await open(new Error('This commit doesn’t exist anymore.'));
    expect(await screen.findByText('This commit doesn’t exist anymore.')).toBeInTheDocument();
  });
});

describe('the first sentence', () => {
  const here = (state: WhereaboutsBranch['state']) => branch({ main: true, state });
  const there = (state: WhereaboutsBranch['state']) => branch({ main: true, state, kind: 'remote', name: 'origin/main' });
  it.each([
    [[here('has'), there('copy')], 'This change is in main.'],
    [[there('copy')], 'This change is in origin/main, as a copy.'],
    [[here('no'), there('has')], 'This change is in origin/main. Pull to get it into your main.'],
    [[here('has'), there('no')], 'This change is in your main, but not in origin/main yet.'],
    [[here('no'), there('no')], 'This change isn’t in main yet.'],
    [[here('undone'), there('undone')], 'This change was in main, but was taken back.'],
    [[here('undone'), there('no')], 'This change was in main, but was taken back.'],
    // Pulling brings the revert, not the change.
    [[here('has'), there('undone')], 'This change was taken back in origin/main. Your main still has it.'],
    [[here('undone'), there('has')], 'You took this change back in your main. It’s still in origin/main.'],
    [[branch()], 'This project has no main branch to look at.'],
  ])('for case %#', (branches, text) => {
    expect(describeMain(branches)).toBe(text);
  });

  it.each([
    [places(), 'This project has no tagged versions.'],
    [places({ tags: 2 }), 'No tagged version has it yet.'],
    [places({ tags: 2, versions: ['v1'] }), 'The first version with it is v1.'],
    [places({ tags: 3, versions: ['v1', 'v2', 'v3'] }), 'The first version with it is v1, and 2 other tags have it too.'],
  ])('about versions, for case %#', (value, text) => {
    expect(describeVersions(value)).toBe(text);
  });
});
