import type { NoteGroup, NoteItem, ReleaseNotes } from './types';

/** Turns commits into a list of what’s new. No Git here, so that tests can try anything. */

export interface NoteCommit {
  oid: string;
  author: string;
  message: string;
}

/** The first words that many projects start their messages with, and what those mean to people who use the project. */
const KINDS: readonly (readonly [title: string, prefixes: readonly string[]])[] = [
  ['New', ['feat', 'feature']],
  ['Fixed', ['fix', 'bugfix', 'hotfix']],
  ['Faster', ['perf']],
  ['Documentation', ['docs', 'doc']],
  ['Behind the scenes', ['chore', 'ci', 'build', 'test', 'tests', 'style', 'refactor', 'deps', 'wip']],
];
export const BREAKING = 'Changes that need your attention';
export const OTHER = 'Other changes';
const ORDER = [BREAKING, 'New', 'Fixed', 'Faster', OTHER, 'Documentation', 'Behind the scenes'];

const PREFIX = /^([a-z]+)(?:\(([^()]*)\))?(!)?: +(?=\S)/i;

function readItem({ oid, author, message }: NoteCommit): NoteItem & { group: string; styled: boolean } {
  const subject = message.trimStart().split('\n', 1)[0]!.trim();
  const breaking = /^BREAKING[ -]CHANGE: /m.test(message);
  const found = PREFIX.exec(subject);
  const kind = found && KINDS.find(([, prefixes]) => prefixes.includes(found[1]!.toLowerCase()));
  if (!found || !kind) return { oid, author, text: subject || '(no message)', group: breaking ? BREAKING : OTHER, styled: false };
  const rest = subject.slice(found[0].length);
  const text = found[2] ? `${found[2]}: ${rest}` : rest.charAt(0).toUpperCase() + rest.slice(1);
  return { oid, author, text, group: breaking || found[3] ? BREAKING : kind[0], styled: true };
}

/** Commits that the same list takes back again, and what they were about. `commits` has the newest first. */
export function takenBack(commits: readonly NoteCommit[]): Set<string> {
  const known = new Set(commits.map(({ oid }) => oid));
  const gone = new Set<string>();
  for (const { oid, message } of commits) {
    // A revert that was reverted itself doesn’t count.
    if (gone.has(oid)) continue;
    const about = /This reverts commit ([0-9a-f]{40,64})/.exec(message)?.[1];
    if (about && known.has(about) && about !== oid) gone.add(oid).add(about);
  }
  return gone;
}

export function buildNotes(commits: readonly NoteCommit[]): Pick<ReleaseNotes, 'groups' | 'people' | 'takenBack'> {
  const gone = takenBack(commits);
  const kept = commits.filter(({ oid }) => !gone.has(oid));
  const items = kept.map(readItem);
  // One “fix:” among hundreds of other messages doesn’t make it a habit.
  const styled = items.filter((item) => item.styled).length * 2 >= items.length;
  const groups = new Map<string, NoteItem[]>();
  for (const { group, styled: _, ...item } of items) {
    const title = styled || group === BREAKING ? group : OTHER;
    groups.set(title, [...(groups.get(title) ?? []), item]);
  }
  return {
    groups: ORDER.flatMap((title): NoteGroup[] => (groups.has(title) ? [{ title, items: groups.get(title)! }] : [])),
    people: [...new Set(kept.flatMap(peopleIn))].sort((a, b) => a.localeCompare(b, 'en')),
    takenBack: gone.size,
  };
}

function peopleIn({ author, message }: NoteCommit): string[] {
  const helpers = [...message.matchAll(/^Co-authored-by: *([^<\n]*?) *<[^>\n]*>\s*$/gim)].map((match) => match[1]!);
  return [author, ...helpers].filter(Boolean);
}

/** As Markdown, or as plain text for the message of a tag. */
export function notesText({ groups, people }: Pick<ReleaseNotes, 'groups' | 'people'>, { markdown, names }: { markdown: boolean; names: boolean }): string {
  const only = groups.length === 1 && groups[0]!.title === OTHER;
  const parts = groups.map(({ title, items }) => {
    const heading = markdown ? `### ${title}\n\n` : `${title}:\n`;
    const list = items.map(({ text, author }) => `- ${text}${names && author ? ` (${author})` : ''}`).join('\n');
    return only ? list : `${heading}${list}`;
  });
  if (names && people.length > 0) parts.push(`Thanks to ${people.length === 1 ? people[0] : `${people.slice(0, -1).join(', ')} and ${people.at(-1)}`}.`);
  return parts.join('\n\n');
}
