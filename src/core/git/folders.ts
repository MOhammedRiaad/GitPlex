import type { ShownFolders } from '../../shared/types';
import type { Repository } from './repository';

/** Showing only some folders of a project, which Git calls a sparse checkout. */

const MAX_LISTED = 2000;

/** Whether a folder is on disk when only `chosen` ones are. Those around a chosen one always are. */
export function isShown(folder: string, chosen: readonly string[]): boolean {
  if (folder === '') return true;
  return chosen.some((name) => folder === name || folder.startsWith(`${name}/`) || name.startsWith(`${folder}/`));
}

function parentsOf(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** The folder a file is in, or an empty string at the top. */
export function folderOf(path: string): string {
  return parentsOf(path).at(-1) ?? '';
}

/**
 * Files that Git ignores and that disappear with a hidden folder. Git deletes a folder it hides even
 * if there are ignored files in it, but it never touches a folder it doesn’t know.
 */
export function ignoredInHidden(ignored: readonly string[], chosen: readonly string[], tracked: ReadonlySet<string>): string[] {
  return ignored.filter((path) =>
    parentsOf(path.replace(/\/$/, '')).some((folder) => tracked.has(folder) && !isShown(folder, chosen)),
  );
}

/** Leaves out folders inside another one in the list. */
export function withoutNested(folders: readonly string[]): string[] {
  const all = new Set(folders);
  return [...all].filter((folder) => !parentsOf(folder).some((parent) => all.has(parent))).sort();
}

/** Reads a name the way Git writes it when it has special characters: "a\\tb". */
export function unquote(name: string): string {
  if (!name.startsWith('"')) return name;
  const special: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' };
  const bytes: Buffer[] = [];
  for (const [part, octal, letter] of name.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/g)) {
    if (octal) bytes.push(Buffer.from([parseInt(octal, 8)]));
    else bytes.push(Buffer.from(letter ? (special[letter] ?? letter) : part));
  }
  return Buffer.concat(bytes).toString('utf8');
}

/** Every folder in the current commit. */
export async function projectFolders(repo: Repository): Promise<string[]> {
  if (!(await repo.resolve('HEAD'))) return [];
  // Submodules look like folders here, but Git shows and hides them on its own.
  const { stdout } = await repo.read(['ls-tree', '-r', '-d', '-z', 'HEAD']);
  return stdout.split('\0').flatMap((line) => {
    const match = /^040000 tree [0-9a-f]+\t(.+)$/s.exec(line);
    // A name like this could pass for an option, or for two folders.
    return match && !/^-|[\n\r]/.test(match[1]!) ? [match[1]!] : [];
  });
}

export async function readFolders(repo: Repository, all?: readonly string[]): Promise<ShownFolders> {
  const [active, folders] = await Promise.all([repo.sparse(), all ?? projectFolders(repo)]);
  const available = folders.filter((folder) => folder.split('/').length <= 2).slice(0, MAX_LISTED);
  if (!active) return { active, ownPatterns: false, chosen: [], available };
  // Before Git 2.37, plain patterns were the default.
  const simple = (await repo.setting('core.sparseCheckoutCone', '--type=bool')) ?? String(repo.supports(2, 37));
  if (simple !== 'true') return { active, ownPatterns: true, chosen: [], available };
  const { stdout, stderr } = await repo.read(['-c', 'core.quotePath=false', 'sparse-checkout', 'list']);
  // Someone edited the file, so that it no longer is a list of folders.
  if (/disabling cone|unrecognized pattern/i.test(stderr)) return { active, ownPatterns: true, chosen: [], available };
  return { active, ownPatterns: false, chosen: stdout.split('\n').filter(Boolean).map(unquote), available };
}
