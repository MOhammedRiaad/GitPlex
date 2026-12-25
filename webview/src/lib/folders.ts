/** Choosing folders in a list with two levels. Choosing a folder also chooses everything in it. */

export interface FolderNode {
  path: string;
  /** Folders to choose from inside it. */
  children: string[];
}

/** Deeper folders only show up when someone chose them before. */
export function folderTree(available: readonly string[], chosen: readonly string[]): FolderNode[] {
  const all = [...new Set([...available, ...chosen])].sort();
  const grouped = new Map<string, string[]>();
  for (const path of all) {
    const slash = path.indexOf('/');
    const root = slash === -1 ? path : path.slice(0, slash);
    let children = grouped.get(root);
    if (!children) {
      children = [];
      grouped.set(root, children);
    }
    if (slash !== -1) children.push(path);
  }
  return [...grouped].map(([path, children]) => ({ path, children }));
}

function isInside(path: string, folder: string): boolean {
  return path.startsWith(`${folder}/`);
}

export function folderState(selection: readonly string[], path: string): 'all' | 'some' | 'none' {
  if (selection.some((chosen) => chosen === path || isInside(path, chosen))) return 'all';
  return selection.some((chosen) => isInside(chosen, path)) ? 'some' : 'none';
}

/** Folders that are chosen along with a folder between them and the top can’t be left out by themselves. */
export function isFixed(selection: readonly string[], path: string): boolean {
  return selection.some((chosen) => chosen.includes('/') && isInside(path, chosen));
}

export function toggleFolder(tree: readonly FolderNode[], selection: readonly string[], path: string, on: boolean): string[] {
  if (on && folderState(selection, path) === 'all') return [...selection];
  const without = selection.filter((chosen) => chosen !== path && !isInside(chosen, path));
  const parent = tree.find((node) => isInside(path, node.path));
  if (on) {
    const next = [...without, path];
    if (!parent) return next.sort();
    const complete = parent.children.every((child) => folderState(next, child) === 'all');
    return (complete ? [...next.filter((chosen) => !isInside(chosen, parent.path)), parent.path] : next).sort();
  }
  if (!parent || !without.includes(parent.path)) return without.sort();
  // Leaving out one folder means choosing all the others.
  const others = parent.children.filter((child) => child !== path && !isInside(child, path) && !isInside(path, child));
  return withoutNested([...without.filter((chosen) => chosen !== parent.path), ...others]);
}

function withoutNested(folders: string[]): string[] {
  return folders.filter((folder) => !folders.some((other) => isInside(folder, other))).sort();
}

export function sameFolders(a: readonly string[], b: readonly string[]): boolean {
  return [...a].sort().join('\0') === [...b].sort().join('\0');
}
