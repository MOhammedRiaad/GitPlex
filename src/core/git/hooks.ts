import { access, chmod, mkdir, open, readdir, rename, stat, writeFile } from 'node:fs/promises';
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
/** Hooks can also be large programs, and the start says enough about them. */
const MAX_HOOK_PREVIEW_BYTES = 16 * 1024;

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

async function readHead(path: string, limit: number): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(path, 'r');
    const buf = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buf, 0, limit, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readHook(folder: string, file: string): Promise<Hook | null> {
  const name = file.endsWith(OFF) ? file.slice(0, -OFF.length) : file;
  if (!NAMES.has(name)) return null;
  const path = join(folder, file);
  // Many projects link to a script that they keep with the code, and Git runs those too.
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return null;
  const text = await readHead(path, MAX_HOOK_PREVIEW_BYTES);
  // Except on Windows, Git skips files that aren’t marked as programs.
  const runs = process.platform === 'win32' || (info.mode & 0o111) !== 0;
  return { name, enabled: file === name && runs, lfs: /\bgit[- ]lfs\b/.test(text) };
}

/** What a hook runs, to show before it’s turned on. Null when there’s no such hook. */
export async function readHookContent(folder: string, name: string): Promise<string | null> {
  if (!NAMES.has(name)) return null;
  // Turning it on uses the file that’s off, when there is one.
  for (const path of [join(folder, name + OFF), join(folder, name)]) {
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) continue;
    const text = await readHead(path, MAX_HOOK_PREVIEW_BYTES);
    if (text.includes('\0')) return '(This check is a program, so there’s no text to show.)';
    return info.size > MAX_HOOK_PREVIEW_BYTES ? `${text}\n(The rest is too long to show.)` : text;
  }
  return null;
}

/** Where the file of a hook is, whether it’s on or off. */
export async function hookFile(repo: Repository, name: string): Promise<string | null> {
  if (!NAMES.has(name)) return null;
  const { folder, items } = await readHooks(repo);
  if (!items.some((item) => item.name === name)) return null;
  const on = join(folder, name);
  return (await exists(on)) ? on : join(folder, name + OFF);
}

/** A change to a hook, as the planner describes it. */
export type HookChange = { name: string; create: string } | { name: string; enabled: boolean };

export async function changeHook(folder: string, change: HookChange): Promise<void> {
  if (!NAMES.has(change.name)) throw new Error(`Unknown hook name “${change.name}”.`);
  const [on, off] = [join(folder, change.name), join(folder, change.name + OFF)];
  if ('create' in change) {
    await mkdir(folder, { recursive: true });
    // Fails when there’s already one, instead of replacing it.
    await writeFile(on, change.create, { flag: 'wx', mode: 0o755 });
    return;
  }
  // It can also be off because it isn’t marked as a program, and then its name stays.
  const [from, to] = change.enabled ? [off, on] : [on, off];
  if (!change.enabled || (await exists(off))) {
    if (await exists(to)) throw new Error(`There’s already a file named “${basename(to)}”. Rename or delete one of them first.`);
    await rename(from, to);
  }
  if (change.enabled) await chmod(on, 0o755);
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
