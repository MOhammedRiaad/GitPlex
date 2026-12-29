import { cp, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { temporaryFolder, TestRepo } from './testRepo';

/** Shows only the folder `app`. `docs` and `media/raw` are part of the project, but not on disk. */
export async function sparseRepo(): Promise<TestRepo> {
  const test = await TestRepo.create();
  for (const path of ['app/main.txt', 'app/deep/more.txt', 'docs/guide.txt', 'media/raw/a.txt']) await test.write(path, `${path}\n`);
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', 'Add folders');
  await test.git('sparse-checkout', 'init', '--cone');
  await test.git('sparse-checkout', 'set', 'app');
  return test;
}

let template: Promise<string> | undefined;

/** Built once per test file and copied, because Git needs seconds for submodules on Windows. */
function submoduleTemplate(): Promise<string> {
  template ??= (async () => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), 'gitplex-template-')));
    const [library, test] = [await TestRepo.create(), await TestRepo.create()];
    await library.commitFile('library.txt', 'one\n', 'First version');
    await Promise.all([rename(library.root, join(folder, 'library')), rename(test.root, join(folder, 'project'))]);
    const project = await TestRepo.at(join(folder, 'project'));
    // A relative address keeps working in the copies.
    await project.git('submodule', '--quiet', 'add', '--', './../library', 'libs/library');
    await project.git('commit', '--quiet', '-m', 'Add the library');
    return folder;
  })();
  return template;
}

afterAll(async () => {
  if (template) await rm(await template, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A project with the repository `library` inside it, at `libs/library`. */
export async function repoWithSubmodule(): Promise<{ test: TestRepo; library: TestRepo }> {
  const [from, to] = [await submoduleTemplate(), await temporaryFolder()];
  await cp(from, to, { recursive: true, preserveTimestamps: true });
  // Git also remembers the complete address, which still leads to the original.
  for (const file of ['.git/config', '.git/modules/libs/library/config']) {
    const path = join(to, 'project', file);
    const text = await readFile(path, 'utf8');
    const address = /url = .*library$/m;
    if (!address.test(text)) throw new Error(`No address in ${file}`);
    await writeFile(path, text.replace(address, `url = ${join(to, 'library').replaceAll('\\', '/')}`));
  }
  return { test: await TestRepo.at(join(to, 'project')), library: await TestRepo.at(join(to, 'library')) };
}
