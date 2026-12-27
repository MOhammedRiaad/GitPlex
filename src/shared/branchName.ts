export type Named = 'branch' | 'tag' | 'remote';

/**
 * Checks a name while the user types. Follows `git check-ref-format --branch`.
 * Returns a sentence that says what to change, or null when the name is fine.
 */
export function branchNameProblem(name: string, kind: Named = 'branch'): string | null {
  const names = `${kind[0]!.toUpperCase()}${kind.slice(1)} names`;
  if (name === '') return `Enter a ${kind} name.`;
  if (name.length > 250) return `${names} are too long.`;
  if (/\s/.test(name)) return `${names} can’t contain spaces. Use a dash instead.`;
  // eslint-disable-next-line no-control-regex
  const forbidden = /[\x00-\x20\x7f~^:?*[\\]/.exec(name);
  if (forbidden) return `${names} can’t contain ${describeCharacter(forbidden[0])}.`;
  if (name.startsWith('-')) return `${names} can’t start with a dash.`;
  if (name === '@') return `A ${kind} can’t be named “@”.`;
  if (name === 'HEAD') return 'Git reserves the name “HEAD”.';
  if (name.includes('..')) return `${names} can’t contain two dots in a row.`;
  if (name.includes('@{')) return `${names} can’t contain “@{”.`;
  if (kind === 'remote' && name.includes('/')) return `${names} can’t contain a slash.`;
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) {
    return 'Use a slash only between two words, such as feature/login.';
  }
  if (name.endsWith('.')) return `${names} can’t end with a dot.`;
  const parts = name.split('/');
  if (parts.some((part) => part.startsWith('.'))) return `No part of a ${kind} name can start with a dot.`;
  if (parts.some((part) => part.endsWith('.lock'))) return `No part of a ${kind} name can end with “.lock”.`;
  return null;
}

/** Finds an existing branch, tag or remote that would stop `name` from being created, or null. */
export function branchNameConflict(name: string, existing: readonly string[], kind: Named = 'branch'): string | null {
  const wanted = name.toLowerCase();
  for (const branch of existing) {
    const other = branch.toLowerCase();
    if (branch === name) return `A ${kind} named “${branch}” already exists.`;
    // Windows and macOS store branches in files that ignore upper and lower case.
    if (other === wanted) return `“${branch}” already exists and differs only in upper and lower case.`;
    if (other.startsWith(`${wanted}/`) || wanted.startsWith(`${other}/`)) {
      return `“${name}” clashes with the existing ${kind} “${branch}”, because Git treats the slash like a folder.`;
    }
  }
  return null;
}

function describeCharacter(character: string): string {
  return character.charCodeAt(0) < 0x20 || character === '\x7f' ? 'control characters' : `“${character}”`;
}

/** Names that can’t both be there, because Windows and macOS keep tags in files and folders. */
export function namesClash(one: string, other: string): boolean {
  const [a, b] = [one.toLowerCase(), other.toLowerCase()];
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
