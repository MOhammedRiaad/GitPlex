/** The known kinds start in their own way. The others are long and have digits, which few names are. */
function looksLikeToken(user: string): boolean {
  return /^(?:gh[pousr]_|github_pat_|glpat-|ATBB|ATCTT)/.test(user) || (/^[\w=-]{30,}$/.test(user) && /\d/.test(user));
}

/** Hides a password or token in an address, such as https://ada:secret@example.com or https://ghp_xxx@github.com. */
export function hidePassword(text: string): string {
  // First redact scheme://user:password@ (greedily up to the last @ in the authority so @-in-passwords don't leak).
  const withoutUserPass = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/]+@/gi, '$1•••@');
  // A token can also stand alone, where a name such as https://ada@example.com would be.
  return withoutUserPass.replace(/\b(https?:\/\/)([^\s/:@]+)@/gi, (all, scheme: string, user: string) =>
    looksLikeToken(user) ? `${scheme}•••@` : all,
  );
}

/** Formats a git command for people to read and paste into a POSIX-style shell. */
export function formatCommand(args: readonly string[]): string {
  return ['git', ...args].map(quoteArgument).join(' ');
}

export function quoteArgument(argument: string): string {
  if (argument !== '' && /^[\w@%+=:,./-]+$/.test(argument)) return argument;
  return `'${argument.replaceAll("'", `'\\''`)}'`;
}
