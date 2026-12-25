import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSpace } from '../../src/core/git/space';
import { TestRepo, temporaryFolder } from '../helpers/testRepo';

describe('cleaning up', () => {
  it('tidies up the history without losing undo steps', async () => {
    const test = await TestRepo.create();
    await test.write('new.txt', 'never committed\n');
    await test.performOk({ type: 'discard', paths: ['new.txt'] });
    await test.performOk({ type: 'optimize' });
    expect((await readSpace(test.repo)).history).toBeGreaterThan(0);
    expect(await test.git('count-objects')).toMatch(/^0 objects/);
    await test.performOk({ type: 'undo' });
    expect(await test.read('new.txt')).toBe('never committed\n');
  });

  it('deletes only the ignored files that were chosen', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', 'build/\n*.log\n.env\n\\[a].tmp\na.tmp\n');
    for (const path of ['build/deep/x.o', 'one.log', '.env', '[a].tmp', 'a.tmp', 'new.txt']) await test.write(path, 'x');
    expect((await readSpace(test.repo)).ignored).toEqual(['.env', '[a].tmp', 'a.tmp', 'build/', 'one.log']);
    const request = { type: 'deleteIgnored', paths: ['build/', '[a].tmp'] } as const;
    expect(await test.plan({ ...request, paths: [...request.paths] })).toMatchObject({
      plan: { risk: 'danger', confirmLabel: 'Delete 1 folder and 1 file', undo: { available: false } },
    });
    await test.performOk({ ...request, paths: [...request.paths] });
    expect(await test.read('build/deep/x.o')).toBeNull();
    expect(await test.read('[a].tmp')).toBeNull();
    for (const path of ['one.log', '.env', 'a.tmp', 'new.txt', 'README.md']) expect(await test.read(path)).not.toBeNull();
  });

  it('refuses files that aren’t ignored, and repositories', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', 'vendor/\n');
    await test.write('mine.txt', 'x');
    await test.write('vendor/a.txt', 'a');
    await test.runner.run(join(test.root, 'vendor'), ['init', '--quiet']);
    const problem = async (...paths: string[]) => {
      const planned = await test.plan({ type: 'deleteIgnored', paths });
      return planned.ok ? null : planned.problem;
    };
    expect(await problem('mine.txt')).toContain('doesn’t ignore them anymore');
    expect(await problem('README.md')).toContain('doesn’t ignore them anymore');
    expect(await problem('vendor/')).toBe('“vendor/” is a repository of its own.');
  });

  it('never follows a link out of the project', async () => {
    const test = await TestRepo.create();
    await test.commitFile('.gitignore', 'build/\n');
    const outside = await temporaryFolder();
    await writeFile(join(outside, 'precious.txt'), 'keep');
    await mkdir(join(test.root, 'build'));
    // On Windows, a junction needs no special rights, and tools such as pnpm make them.
    await symlink(outside, join(test.root, 'build/link'), 'junction');
    await test.performOk({ type: 'deleteIgnored', paths: ['build/'] });
    expect(await test.read('build/link/precious.txt')).toBeNull();
    expect(await readFile(join(outside, 'precious.txt'), 'utf8')).toBe('keep');
  });
});
