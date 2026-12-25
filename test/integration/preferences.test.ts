import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestRepo, temporaryFolder } from '../helpers/testRepo';

/** Every test gets its own settings file, because these actions change it. */
let globalFile: string;
beforeEach(async () => {
  const home = await temporaryFolder();
  globalFile = join(home, '.gitconfig');
  await writeFile(globalFile, '[user]\n\tname = Test User\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', globalFile);
  // For Git before 2.32.
  vi.stubEnv('HOME', home);
});
afterEach(() => vi.unstubAllEnvs());

const setup = async (test: TestRepo) => {
  const { identity, preferences } = await test.service.setup();
  if (!identity.ok || !preferences.ok) throw new Error('A section couldn’t be read');
  return { identity: identity.value, preferences: preferences.value };
};

describe('name and email', () => {
  it('apply to one project or to all of them', async () => {
    const test = await TestRepo.create();
    const { identity } = await setup(test);
    expect(identity).toEqual({ name: 'Test User', email: 'test@example.com', own: false });
    await test.performOk({ type: 'setIdentity', name: ' Ada ', email: 'ada@work.example', everywhere: false });
    expect((await setup(test)).identity).toEqual({ name: 'Ada', email: 'ada@work.example', own: true });
    await test.commitFile('a.txt', 'a');
    expect(await test.git('log', '-1', '--format=%an <%ae>')).toBe('Ada <ada@work.example>');

    // The setting for everything has to win over the one this project had.
    await test.performOk({ type: 'setIdentity', name: 'Ada L.', email: 'ada@home.example', everywhere: true });
    expect((await setup(test)).identity).toEqual({ name: 'Ada L.', email: 'ada@home.example', own: false });
    expect(await test.git('config', '--global', 'user.name')).toBe('Ada L.');
  });

  it('get asked for when they’re missing', async () => {
    const test = await TestRepo.create();
    await writeFile(globalFile, '[user]\n\tuseConfigOnly = true\n');
    await test.write('a.txt', 'a');
    expect((await setup(test)).identity).toEqual({ name: null, email: null, own: false });
    const commit = { type: 'commit', message: 'x', amend: false, all: true } as const;
    expect(await test.perform(commit)).toMatchObject({ status: 'failed', suggestion: expect.stringContaining('Project setup') });
    await test.performOk({ type: 'setIdentity', name: 'Ada', email: 'ada@example.com', everywhere: true });
    await test.performOk(commit);
  });
});

describe('preferences', () => {
  it('turn on and off, also over a setting of the project', async () => {
    const test = await TestRepo.create();
    await test.git('config', 'fetch.prune', 'false');
    const names = (await setup(test)).preferences.map(({ name }) => name);
    expect(names).toContain('rememberConflicts');
    expect(names.includes('longPaths')).toBe(process.platform === 'win32');
    for (const enabled of [true, false]) {
      for (const name of names) await test.performOk({ type: 'setPreference', name, enabled });
      expect((await setup(test)).preferences).toEqual(names.map((name) => ({ name, enabled })));
    }
  });

  it('still let conflicts be found and resolved', async () => {
    const test = await TestRepo.create();
    await test.performOk({ type: 'setPreference', name: 'showOriginal', enabled: true });
    await test.performOk({ type: 'setPreference', name: 'rememberConflicts', enabled: true });
    await test.makeConflict();
    const merge = { type: 'merge', source: 'other', strategy: 'auto' } as const;
    expect(await test.perform(merge)).toMatchObject({ status: 'conflicts' });
    expect(await test.read('shared.txt')).toMatch(/^\|{7} /m);
    expect(await test.plan({ type: 'stage', paths: ['shared.txt'] })).toMatchObject({ plan: { risk: 'caution' } });
    await test.write('shared.txt', 'both\n');
    await test.performOk({ type: 'stage', paths: ['shared.txt'] });
    await test.performOk({ type: 'continue' });
    await test.performOk({ type: 'undo' });
    // The second time, Git fills in the answer, and leaves it to you to stage it.
    expect(await test.perform(merge)).toMatchObject({ status: 'conflicts' });
    expect(await test.read('shared.txt')).toBe('both\n');
  });
});
