import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { repoWithSubmodule } from '../helpers/special';
import { TestRepo } from '../helpers/testRepo';

const tree = '^{tree}';

describe('with only some folders on disk', () => {
  /** `old` has another version of a file in a hidden folder. */
  async function hiddenChange() {
    const test = await TestRepo.create();
    const old = await test.commitFile('docs/guide.txt', 'old\n', 'Old');
    await test.commitFile('docs/guide.txt', 'new\n', 'Change a hidden file');
    await test.commitFile('app/main.txt', 'main\n', 'Newest');
    await test.git('sparse-checkout', 'init', '--cone');
    await test.git('sparse-checkout', 'set', 'app');
    return { test, old };
  }

  it('going back changes hidden files in the commit, without putting them on disk', async () => {
    const { test, old } = await hiddenChange();
    await roundTrip(test, { type: 'goBack', commit: old, message: 'Back' });
    expect(await test.git('rev-parse', `HEAD${tree}`)).toBe(await test.git('rev-parse', `${old}${tree}`));
    expect(await test.read('docs/guide.txt')).toBeNull();
  });

  it('combining keeps hidden files', async () => {
    const { test, old } = await hiddenChange();
    const now = await test.git('rev-parse', `HEAD${tree}`);
    await roundTrip(test, { type: 'combineCommits', commit: old, message: 'One' });
    expect(await test.git('rev-parse', `HEAD${tree}`)).toBe(now);
    expect(await test.read('docs/guide.txt')).toBeNull();
  });
});

describe('with a repository inside', () => {
  it('going back changes its version, and says that its folder stays', async () => {
    const { test } = await repoWithSubmodule();
    const path = 'libs/library';
    const old = await test.git('rev-parse', 'HEAD');
    const version = await test.git('rev-parse', `HEAD:${path}`);
    await test.git('-C', path, 'commit', '--quiet', '--allow-empty', '-m', 'Inside');
    await test.git('commit', '--quiet', '-am', 'Newer inside');
    expect(await test.plan({ type: 'goBack', commit: old, message: 'Back' })).toMatchObject({
      plan: { warnings: [expect.stringContaining(`${path} is a repository of its own`)] },
    });
    await test.performOk({ type: 'goBack', commit: old, message: 'Back' });
    expect(await test.git('rev-parse', `HEAD:${path}`)).toBe(version);
    expect((await test.service.state()).unstaged).toMatchObject([{ path, submodule: true }]);
  });
});
