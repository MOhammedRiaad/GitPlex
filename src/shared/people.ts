import type { Person } from './types';

/** Why Git wouldn’t take this name or address, or null. */
export function identityProblem(name: string, email: string): string | null {
  if (!name) return 'Enter a name.';
  if (!email) return 'Enter an email address.';
  // Git uses these to write down where the name ends, and drops them from it.
  // eslint-disable-next-line no-control-regex
  if (/^-|[<>\u0000-\u001f]/.test(name)) return 'Names can’t start with a dash, or contain < or >.';
  // Git removes these from the ends of a name, so nothing would be left.
  if (/^[\s.,:;"\\']+$/.test(name)) return 'A name needs at least one letter.';
  // eslint-disable-next-line no-control-regex
  if (/^-|[\u0000-\u001f]/.test(email) || !/^[^\s<>@]+@[^\s<>@]+$/.test(email)) return 'That doesn’t look like an email address.';
  return null;
}

const TRAILER = /^[A-Za-z0-9][A-Za-z0-9-]*: \S/;

/** Adds the lines at the end of a commit message that GitHub, GitLab and others show as further authors. */
export function withCoAuthors(message: string, people: readonly Person[]): string {
  const text = message.trimEnd();
  const known = text.toLowerCase();
  const lines = people
    .map(({ name, email }) => ({ line: `Co-authored-by: ${name.trim()} <${email.trim()}>`, email: email.trim().toLowerCase() }))
    .filter(({ email }, index, all) => all.findIndex((other) => other.email === email) === index)
    .filter(({ email }) => !new RegExp(`^co-authored-by: .*<${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>$`, 'm').test(known))
    .map(({ line }) => line);
  if (lines.length === 0) return message;
  // Such lines have to stand together. The first line of a message is never one of them.
  const last = text.split(/\n[ \t]*\n/).slice(1).at(-1);
  const joins = last !== undefined && last.split('\n').every((line) => TRAILER.test(line));
  return `${text}${joins ? '\n' : '\n\n'}${lines.join('\n')}`;
}
