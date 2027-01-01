import { beforeEach, describe, expect, it } from 'vitest';
import type { OperationRequest } from '../../src/shared/types';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

let local: TestRepo;
let remote: TestRepo;
/** The tips to start from, by the name they’re asked for. */
let tips: Record<string, string>;

const create = (startPoint: string, checkout = true): Extract<OperationRequest, { type: 'createBranch' }> => ({
  type: 'createBranch',
  name: 'topic',
  startPoint,
  checkout,
});
const tip = (name: string) => local.git('rev-parse', `${name}^{commit}`);
const upstream = () => local.git('for-each-ref', '--format=%(upstream)', 'refs/heads/topic');
const planned = async (request: OperationRequest) => {
  const result = await local.plan(request);
  if (!result.ok) throw new Error(result.problem);
  return result.plan;
};

/** On main, with another branch, a tag with a message, and a remote main that has a commit of its own. */
beforeEach(async () => {
  ({ local, remote } = await TestRepo.withRemote());
  await local.commitFile('shared.txt', 'one\n');
  await local.git('switch', '--quiet', '--create', 'other');
  await local.commitFile('shared.txt', 'other\n');
  await local.git('switch', '--quiet', 'main');
  await local.commitFile('shared.txt', 'released\n');
  await local.git('tag', '--annotate', 'v1', '--message', 'The first version');
  await local.commitFile('shared.txt', 'sent\n');
  await local.git('push', '--quiet');
  await local.git('reset', '--quiet', '--hard', 'HEAD~1');
  await local.commitFile('shared.txt', 'mine\n');
  await local.git('config', 'push.default', 'upstream');
  tips = {
    'refs/heads/other': await tip('other'),
    'refs/remotes/origin/main': await tip('origin/main'),
    'refs/tags/v1': await tip('v1'),
  };
});

describe.each(['refs/heads/other', 'refs/remotes/origin/main', 'refs/tags/v1'])('a new branch from %s', (start) => {
  it('starts there, isn’t linked to anything, and is undone', async () => {
    await roundTrip(local, create(start));
    expect(await tip('topic')).toBe(tips[start]);
    expect(await local.git('symbolic-ref', '--short', 'HEAD')).toBe('topic');
    expect(await upstream()).toBe('');
  });

  it('can be made without switching', async () => {
    await roundTrip(local, create(start, false));
    expect(await tip('topic')).toBe(tips[start]);
    expect(await local.git('symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(await upstream()).toBe('');
  });
});

it.each(['origin/main', 'refs/remotes/origin/main'])('a plain push from a branch started at %s doesn’t reach main', async (start) => {
  const before = await remote.git('rev-parse', 'main');
  await local.performOk(create(start));
  await local.commitFile('new.txt', 'new\n');
  await expect(local.git('push')).rejects.toThrow();
  expect(await remote.git('rev-parse', 'main')).toBe(before);
});

it.each([
  ['other', 'refs/tags/other'],
  ['other', 'refs/heads/other'],
])('takes the chosen one of a branch and a tag named %s: %s', async (name, start) => {
  await local.git('tag', name, 'v1');
  const plan = await planned(create(start));
  expect(plan.steps[0]!.command).toBe(`git switch --create topic ${start}`);
  await local.performOk(create(start));
  expect(await tip('topic')).toBe(await tip(start));
});

it('refuses a branch that was deleted after the preview', async () => {
  const plan = await planned(create('refs/heads/other'));
  await local.git('branch', '--quiet', '--delete', '--force', 'other');
  const result = await local.service.execute(create('refs/heads/other'), plan.fingerprint);
  expect(result.status).not.toBe('done');
  expect(await local.git('branch', '--list', 'topic')).toBe('');
});

it('refuses to go on when the start moved after the preview', async () => {
  const plan = await planned(create('refs/heads/other'));
  const moved = await local.git('commit-tree', 'other^{tree}', '-p', 'other', '-m', 'Moved');
  await local.git('update-ref', 'refs/heads/other', moved);
  expect(await local.service.execute(create('refs/heads/other'), plan.fingerprint)).toMatchObject({ status: 'changed' });
  expect(await local.git('branch', '--list', 'topic')).toBe('');
});

describe('names that Git looks up somewhere else first', () => {
  /** On main, where Git ignores a file that the branch “hidden” has. */
  beforeEach(async () => {
    await local.commitFile('.gitignore', '.env\n');
    await local.git('switch', '--quiet', '--create', 'hidden');
    await local.write('.env', 'theirs\n');
    await local.git('add', '--force', '.env');
    await local.git('commit', '--quiet', '-m', 'Add a file that’s ignored');
    await local.git('switch', '--quiet', 'main');
    await local.write('.env', 'mine\n');
  });

  it.each(['heads/hidden', 'ORIG_HEAD', 'orig_head', 'HEAD', '@', 'stash', 'origin', 'BISECT_EXPECTED_REV', 'worktree/gitplex/1'])('starts at the tag %s, and keeps the ignored file', async (name) => {
    const [start, hidden] = [await tip('main~1'), await tip('hidden')];
    await local.git('update-ref', `refs/tags/${name}`, start);
    for (const ref of ['ORIG_HEAD', 'refs/stash', 'refs/worktree/gitplex/1']) await local.git('update-ref', ref, hidden);
    await local.write('.git/BISECT_EXPECTED_REV', `${hidden}\n`);
    await local.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    // Asked too, because some of these only go wrong where upper and lower case are the same.
    expect((await planned(create(`refs/tags/${name}`))).steps[0]!.args.at(-1)).toBe(`refs/tags/${name}`);
    await local.performOk(create(`refs/tags/${name}`));
    expect(await tip('refs/heads/topic')).toBe(start);
    expect(await local.read('.env')).toBe('mine\n');
  });

  it('tells a branch from a tag that only differs in upper and lower case', async () => {
    await local.git('branch', 'Release');
    await local.git('tag', 'release', 'main~1');
    expect((await planned(create('refs/heads/Release'))).steps[0]!.args.at(-1)).toBe('refs/heads/Release');
    await local.performOk(create('refs/heads/Release'));
    expect(await tip('refs/heads/topic')).toBe(await tip('main'));
  });
});

it('keeps uncommitted changes that aren’t in the way', async () => {
  await local.write('new.txt', 'new\n');
  expect((await planned(create('refs/heads/other'))).steps).toHaveLength(1);
  await roundTrip(local, create('refs/heads/other'));
  expect(await local.read('new.txt')).toBe('new\n');
  expect(await local.read('shared.txt')).toBe('other\n');
});

it('takes changes that are in the way along, and is undone as one action', async () => {
  await local.write('shared.txt', 'edited\n');
  const plan = await planned(create('refs/tags/v1'));
  expect(plan.steps.map(({ args }) => args.slice(0, 2).join(' '))).toEqual(['stash push', 'switch --create', 'stash pop']);
  const before = await local.fingerprint();
  // The change is to another line than the tag has, so it has to be settled by hand.
  expect(await local.perform(create('refs/tags/v1'))).toMatchObject({ status: 'conflicts', files: ['shared.txt'] });
  expect(await tip('topic')).toBe(tips['refs/tags/v1']);
  await local.performOk({ type: 'undo' });
  expect(await local.fingerprint()).toBe(before);
});

it('brings changes that fit back onto the new branch', async () => {
  const text = (first: string, last: string) => `${first}\ntwo\nthree\nfour\nfive\n${last}\n`;
  await local.commitFile('long.txt', text('one', 'six'));
  await local.git('switch', '--quiet', '--create', 'far');
  await local.commitFile('long.txt', text('theirs', 'six'));
  await local.git('switch', '--quiet', 'main');
  await local.write('long.txt', text('one', 'my end'));
  expect((await planned(create('refs/heads/far'))).steps).toHaveLength(3);
  await roundTrip(local, create('refs/heads/far'));
  expect(await local.read('long.txt')).toBe(text('theirs', 'my end'));
  expect(await local.git('stash', 'list')).toBe('');
});

it('warns about commits that no branch holds, and undo goes back to them', async () => {
  await local.git('switch', '--quiet', '--detach');
  await local.commitFile('loose.txt', 'loose\n');
  expect(await planned(create('refs/heads/other'))).toMatchObject({ risk: 'caution', commits: { total: 1 } });
  expect((await planned({ type: 'createBranch', name: 'topic', startPoint: await tip('HEAD'), checkout: true })).warnings).toEqual([]);
  await roundTrip(local, create('refs/heads/other'));
});

it('looks at the branch’s files for a short name that a tag has too', async () => {
  await local.git('tag', 'other', 'main');
  await local.write('shared.txt', 'edited\n');
  expect((await planned(create('other'))).steps).toHaveLength(3);
});
