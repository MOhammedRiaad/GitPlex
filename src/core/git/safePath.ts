import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** Whether `target` is equal to or inside `root` (handles drive roots and `..foo` names safely). */
export function isPathInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel);
}

/**
 * Resolves `targetPath` relative to `root` and checks that:
 * 1. Its deepest existing ancestor directory does not escape `realpath(root)` via symlinks.
 * 2. When `noFollowLeaf` is true and the leaf exists, the leaf itself is not a symbolic link.
 */
export async function resolveContained(
  root: string,
  targetPath: string,
  options: { noFollowLeaf?: boolean } = {},
): Promise<{ path: string; inside: boolean; isSymlink: boolean }> {
  const resolvedRoot = resolve(root);
  const realRoot = await realpath(resolvedRoot).catch(() => resolvedRoot);
  const full = resolve(resolvedRoot, targetPath);
  if (!isPathInside(resolvedRoot, full)) return { path: full, inside: false, isSymlink: false };
  const leafInfo = await lstat(full).catch(() => null);
  const isSymlink = leafInfo?.isSymbolicLink() ?? false;
  if (options.noFollowLeaf && isSymlink) return { path: full, inside: false, isSymlink: true };
  // Also verify an existing leaf's own realpath when it's a directory or file (unless noFollowLeaf handled symlinks).
  let dir = leafInfo?.isDirectory() ? full : dirname(full);
  for (;;) {
    const realDir = await realpath(dir).catch(() => null);
    if (realDir !== null) {
      return { path: full, inside: isPathInside(realRoot, realDir), isSymlink };
    }
    const parent = dirname(dir);
    if (parent === dir) return { path: full, inside: false, isSymlink };
    dir = parent;
  }
}

/**
 * Where a file really is, when the way to it leads through a link or a short name such as RUNNER~1. Git
 * always says the real way. The file itself can be a link or missing, so only its folders count.
 */
export async function realPlace(path: string): Promise<string> {
  const full = resolve(path);
  for (let folder = dirname(full); ; folder = dirname(folder)) {
    const real = await realpath(folder).catch(() => null);
    if (real !== null) return join(real, relative(folder, full));
    if (folder === dirname(folder)) return full;
  }
}

/**
 * A pathspec for everything with this text in its path, in any case. The special characters go in
 * brackets, because Git for Windows takes a backslash for part of the path.
 */
export function pathContaining(text: string): string {
  return `:(icase)*${text.replace(/[*?[]/g, '[$&]')}*`;
}

/** Rejects arguments that Git could interpret as flags or that contain NUL bytes. */
export function assertSafeRef(value: string, label = 'revision'): string {
  if (!value || value.startsWith('-') || /[\0\r\n]/.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

/** Runs an async mapper with bounded concurrency to prevent fork storms and EMFILE errors. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
