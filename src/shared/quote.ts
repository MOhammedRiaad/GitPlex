/** Formats a git command for people to read and paste into a POSIX-style shell. */
export function formatCommand(args: readonly string[]): string {
  return ['git', ...args].map(quoteArgument).join(' ');
}

export function quoteArgument(argument: string): string {
  if (argument !== '' && /^[\w@%+=:,./-]+$/.test(argument)) return argument;
  return `'${argument.replaceAll("'", `'\\''`)}'`;
}
