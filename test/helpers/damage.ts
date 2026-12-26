import { spawnSync } from 'node:child_process';
import { chmod, open, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestRepo } from './testRepo';

/** Damages repositories the way a crash or a failing disk does. */

export const objectFile = (test: TestRepo, oid: string) => join(test.repo.commonDir, 'objects', oid.slice(0, 2), oid.slice(2));

export async function damageObject(test: TestRepo, revision: string, how: 'empty' | 'garbage' | 'gone'): Promise<string> {
  const oid = await test.git('rev-parse', revision);
  const file = objectFile(test, oid);
  await chmod(file, 0o644);
  if (how === 'gone') await rm(file);
  else await writeFile(file, how === 'empty' ? '' : 'garbage garbage');
  return oid;
}

export async function packFile(test: TestRepo, ending: 'pack' | 'idx'): Promise<string> {
  const folder = join(test.repo.commonDir, 'objects/pack');
  const name = (await readdir(folder)).find((entry) => entry.endsWith(`.${ending}`))!;
  await chmod(join(folder, name), 0o644);
  return join(folder, name);
}

export async function overwrite(file: string, at: number): Promise<void> {
  const handle = await open(file, 'r+');
  await handle.write(Buffer.alloc(24, 'X'), 0, 24, at);
  await handle.close();
}

/** Whether Git itself finds nothing to complain about, apart from old log entries. */
export function isIntact(test: TestRepo): boolean {
  const { status, stderr, stdout } = spawnSync('git', ['fsck', '--full', '--no-dangling', '--no-reflogs', '--no-progress'], { cwd: test.root, encoding: 'utf8', windowsHide: true });
  const serious = `${stdout}${stderr}`.split('\n').filter((line) => line && !/invalid reflog entry/.test(line));
  return serious.length === 0 && (status === 0 || status === 2);
}
