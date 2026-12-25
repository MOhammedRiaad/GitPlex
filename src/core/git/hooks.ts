import { chmod, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Hook, Hooks } from '../../shared/types';
import type { Repository } from './repository';

/** Commands that Git runs by itself, for example before each commit. Git calls them hooks. */

const NAMES = new Set([
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'pre-auto-gc',
  'post-rewrite',
  'reference-transaction',
  'post-index-change',
  'fsmonitor-watchman',
]);
/** Git only runs a file with the exact name, so this turns it off without losing it. */
const OFF = '.disabled';

export async function readHooks(repo: Repository): Promise<Hooks> {
  const [shared, location] = await Promise.all([
    repo.setting('core.hooksPath', '--type=path'),
    repo.read(['rev-parse', '--git-path', 'hooks']),
  ]);
  const used = resolve(repo.root, location.stdout.replace(/\r?\n$/, ''));
  // Husky points Git at generated files, and keeps the ones people edit next to them.
  const folder = basename(used) === '_' ? dirname(used) : used;
  const files = await readdir(folder).catch((): string[] => []);
  const items = await Promise.all(files.map((file) => readHook(folder, file)));
  return {
    folder: folder.replaceAll('\\', '/'),
    shared: Boolean(shared),
    // When a hook is there twice, the one that runs counts.
    items: items
      .filter((item): item is Hook => item !== null)
      .filter((item, _, all) => item.enabled || !all.some((other) => other.name === item.name && other.enabled))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}

async function readHook(folder: string, file: string): Promise<Hook | null> {
  const name = file.endsWith(OFF) ? file.slice(0, -OFF.length) : file;
  if (!NAMES.has(name)) return null;
  const path = join(folder, file);
  const [info, text] = await Promise.all([stat(path).catch(() => null), readFile(path, 'utf8').catch(() => '')]);
  if (!info?.isFile()) return null;
  // Except on Windows, Git skips files that aren’t marked as programs.
  const runs = process.platform === 'win32' || (info.mode & 0o111) !== 0;
  return { name, enabled: file === name && runs, lfs: /\bgit[- ]lfs\b/.test(text) };
}

/** Where the file of a hook is, whether it’s on or off. */
export async function hookFile(repo: Repository, name: string): Promise<string | null> {
  const { folder, items } = await readHooks(repo);
  if (!items.some((item) => item.name === name)) return null;
  const files = await readdir(folder);
  return join(folder, files.includes(name) ? name : name + OFF);
}

/** A change to a hook, as the planner describes it. */
export type HookChange = { name: string; create: string } | { name: string; enabled: boolean };

export async function changeHook(folder: string, change: HookChange): Promise<void> {
  const [on, off] = [join(folder, change.name), join(folder, change.name + OFF)];
  if ('create' in change) {
    await mkdir(folder, { recursive: true });
    // Fails when there’s already one, instead of replacing it.
    await writeFile(on, change.create, { flag: 'wx', mode: 0o755 });
    return;
  }
  if (!change.enabled) {
    await rename(on, off);
    return;
  }
  await rename(off, on).catch((error: NodeJS.ErrnoException) => {
    // It can also be off because it isn’t marked as a program.
    if (error.code !== 'ENOENT') throw error;
  });
  await chmod(on, 0o755);
}
