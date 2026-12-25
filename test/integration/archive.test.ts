import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { archiveName, saveArchive } from '../../src/core/git/archive';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

/** Names in a zip file, from the list at its end. */
function namesIn(zip: Buffer): string[] {
  const names: string[] = [];
  for (let at = zip.indexOf('PK\x01\x02'); at !== -1; at = zip.indexOf('PK\x01\x02', at + 4)) {
    names.push(zip.subarray(at + 46, at + 46 + zip.readUInt16LE(at + 28)).toString('utf8'));
  }
  return names;
}

describe('saving a version as a zip file', () => {
  it('has the files of that commit in a folder, and nothing else', async () => {
    const test = await TestRepo.create();
    await test.commitFile('src/ü.txt', 'text\n');
    const commit = await test.git('rev-parse', 'HEAD');
    await test.commitFile('later.txt', 'later\n');
    await test.write('new.txt', 'new\n');
    const target = join(await temporaryFolder(), 'my project.zip');
    await writeFile(target, 'an older one');
    await saveArchive(test.repo, commit, 'project-1', target);
    expect(namesIn(await readFile(target)).filter((name) => !name.endsWith('/'))).toEqual(['project-1/README.md', 'project-1/src/ü.txt']);
  });

  it('leaves nothing half-done behind when it can’t finish', async () => {
    const test = await TestRepo.create();
    const folder = await temporaryFolder();
    const target = join(folder, 'a.zip');
    await writeFile(target, 'an older one');
    await expect(saveArchive(test.repo, '1'.repeat(40), 'x', target)).rejects.toThrow();
    const stopped = AbortSignal.abort();
    await expect(saveArchive(test.repo, await test.git('rev-parse', 'HEAD'), 'x', target, stopped)).rejects.toThrow('Cancelled');
    expect(await readdir(folder)).toEqual(['a.zip']);
    expect(await readFile(target, 'utf8')).toBe('an older one');
    await mkdir(join(folder, 'b.zip'));
    await expect(saveArchive(test.repo, await test.git('rev-parse', 'HEAD'), 'x', join(folder, 'b.zip'))).rejects.toThrow();
  });

  it('is named after the newest tag, or the commit', async () => {
    const test = await TestRepo.create();
    const commit = await test.git('rev-parse', 'HEAD');
    expect(await archiveName(test.repo, commit)).toBe(`project-${commit.slice(0, 7)}`);
    await test.git('tag', 'release/1.9');
    await test.git('tag', 'release/1.10');
    expect(await archiveName(test.repo, commit)).toBe('project-release-1.10');
    await expect(archiveName(test.repo, '--output=x')).rejects.toThrow();
  });
});
