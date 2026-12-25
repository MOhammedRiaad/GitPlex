/** One way to describe a file in a .gitignore file. */
export interface IgnoreChoice {
  pattern: string;
  label: string;
  matches(path: string): boolean;
}

/**
 * The ways to ignore a file or folder, most exact first. Folders end with a slash.
 * Empty for names that a .gitignore file can’t hold.
 */
export function ignoreChoices(path: string): IgnoreChoice[] {
  if (/[\r\n\0]/.test(path) || path === '' || path === '/') return [];
  const isFolder = path.endsWith('/');
  const parts = (isFolder ? path.slice(0, -1) : path).split('/');
  if (parts.some((part) => part === '')) return [];
  const name = parts.at(-1)!;
  const inside = (folder: string) => (file: string) => file.startsWith(`${folder}/`);
  const choices: IgnoreChoice[] = [
    isFolder
      ? { pattern: `/${escaped(parts.join('/'))}/`, label: 'Only this folder', matches: inside(parts.join('/')) }
      : { pattern: `/${escaped(path)}`, label: 'Only this file', matches: (file) => file === path || inside(path)(file) },
  ];
  const dot = name.lastIndexOf('.');
  // A name such as .env is all there is, and not a kind of file.
  if (!isFolder && dot > 0 && dot < name.length - 1) {
    const extension = name.slice(dot);
    choices.push({
      pattern: `*${escaped(extension)}`,
      label: `Every ${extension} file`,
      matches: (file) => file.split('/').some((part) => part.endsWith(extension)),
    });
  }
  choices.push({
    pattern: `${escaped(name).replace(/^[#!]/, '\\$&')}${isFolder ? '/' : ''}`,
    label: `Every ${isFolder ? 'folder' : 'file'} named ${name}`,
    matches: isFolder
      ? (file) => file.split('/').slice(0, -1).includes(name)
      : (file) => file.split('/').includes(name),
  });
  for (let length = parts.length - 1; length > 0; length--) {
    const folder = parts.slice(0, length).join('/');
    choices.push({ pattern: `/${escaped(folder)}/`, label: `Everything in ${folder}`, matches: inside(folder) });
  }
  return choices;
}

/** Makes a name mean only itself. Git drops spaces at the end of a line otherwise. */
function escaped(name: string): string {
  return name.replace(/[\\*?[]/g, '\\$&').replace(/ +$/, (spaces) => '\\ '.repeat(spaces.length));
}
