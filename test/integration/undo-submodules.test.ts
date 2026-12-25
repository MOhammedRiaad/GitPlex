import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { repoWithSubmodule } from '../helpers/special';

describe('undo with another repository inside', () => {
  it('works for a commit that moves it to a new version', async () => {
    const { test, library } = await repoWithSubmodule();
    await library.commitFile('library.txt', 'two\n', 'Second version');
    await test.git('-C', 'libs/library', 'pull', '--quiet');
    await test.write('README.md', 'changed\n');
    await roundTrip(test, { type: 'commit', message: 'Use the second version', amend: false, all: true });
    expect(await test.read('libs/library/library.txt')).toBe('two\n');
  });

  it('works when it has edits of its own, and keeps them', async () => {
    const { test } = await repoWithSubmodule();
    await test.write('libs/library/library.txt', 'edited\n');
    await test.write('README.md', 'changed\n');
    await roundTrip(test, { type: 'commit', message: 'Work', amend: false, all: true });
    expect(await test.read('libs/library/library.txt')).toBe('edited\n');
  });

  it('works when it isn’t downloaded', async () => {
    const { test } = await repoWithSubmodule();
    await test.git('submodule', '--quiet', 'deinit', '--force', '--', 'libs/library');
    await test.write('README.md', 'changed\n');
    await roundTrip(test, { type: 'stash', message: '', untracked: true });
  });
});
