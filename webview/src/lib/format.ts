import type { CommitSummary, FileChangeKind, HeadState, Stash } from '../../../src/shared/types';

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export function timeAgo(unixSeconds: number, now = Date.now()): string {
  const elapsed = Math.round(now / 1000) - unixSeconds;
  for (const [unit, seconds] of UNITS) {
    if (Math.abs(elapsed) >= seconds) return relative.format(-Math.trunc(elapsed / seconds), unit);
  }
  return 'just now';
}

export function fullDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function fileSize(bytes: number): string {
  const units = ['KB', 'MB', 'GB'];
  let [size, unit] = [bytes / 1024, 0];
  while (size >= 1024 && unit < units.length - 1) [size, unit] = [size / 1024, unit + 1];
  if (unit === 0 && size > 0 && size < 1) return 'less than 1 KB';
  return `${size < 10 && unit > 0 ? size.toFixed(1) : Math.round(size)} ${units[unit]}`;
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function stashName({ name, branch }: Stash): string {
  return name ?? (branch ? `Changes from ${branch}` : 'Unnamed changes');
}

/** A message to start from when a commit and the newer ones become one. Newest first, as in the graph. */
export function combinedMessage({ subject, body }: { subject: string; body: string }, line: readonly CommitSummary[] | null): string {
  return joinMessages({ subject, body }, (line ?? []).slice(0, -1).reverse());
}

/** The oldest message, and below it a list of the newer ones with whatever more they say. Oldest first. */
export function joinMessages(
  oldest: { subject: string; body: string },
  newer: readonly { subject: string; body?: string }[],
): string {
  const list = newer
    .map(({ subject, body }) => [`- ${subject || '(no message)'}`, body?.replace(/^(?=.)/gm, '  ')].filter(Boolean).join('\n'))
    .join('\n');
  return [oldest.subject, oldest.body, list].filter(Boolean).join('\n\n');
}

/** Says where the files come from, for whoever finds the commit later. */
export function goBackMessage({ subject, oid }: { subject: string; oid: string }): string {
  return `Go back to "${subject || oid.slice(0, 7)}"\n\nThis makes the files the same as in commit ${oid}.`;
}

/** Says that a commit only takes back a part of another one. */
export function partlyRevertedMessage({ subject, oid }: { subject: string; oid: string }): string {
  return `Revert part of "${subject || oid.slice(0, 7)}"\n\nThis takes back some of the changes from commit ${oid}.`;
}

/** Shortens a commit ID, and leaves the name of a branch or tag as it is. */
export function shortVersion(version: string): string {
  return /^[0-9a-f]{40,}$/.test(version) ? version.slice(0, 7) : version;
}

/** The name of a branch or tag without what Git puts in front, or a short commit ID. */
export function versionName(version: string): string {
  return shortVersion(version.replace(/^refs\/(?:heads|remotes|tags)\//, ''));
}

/** The full name of what’s checked out. Null before the first commit. */
export function currentVersion({ branch, oid }: HeadState): string | null {
  return oid && branch ? `refs/heads/${branch}` : oid;
}

export function splitPath(path: string): { name: string; folder: string } {
  const slash = path.lastIndexOf('/', path.length - 2);
  return { name: path.slice(slash + 1), folder: slash === -1 ? '' : path.slice(0, slash) };
}

export const KIND_LABEL: Record<FileChangeKind, string> = {
  added: 'Added',
  modified: 'Modified',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
  typechange: 'Type changed',
  untracked: 'New',
  conflicted: 'Conflict',
};

/** Says in one sentence how the branch compares with its remote. */
export function describeSync(head: HeadState, hasRemote: boolean): string {
  if (!hasRemote) return 'This repository isn’t connected to a remote.';
  if (head.branch === null) return 'You’re looking at a commit, not working on a branch.';
  if (head.upstream === null) return 'This branch is only on your computer.';
  if (head.upstreamGone) return `“${head.upstream}” was deleted from the remote.`;
  const { ahead, behind } = head;
  if (behind > 0 && head.replaced === behind) {
    return `You changed the history of this branch. The remote still has the old version, with ${plural(behind, 'commit')} that yours doesn’t have. Force push to replace it.`;
  }
  const { dropped = 0 } = head;
  if (dropped > 0 && behind > 0) {
    const which = dropped === ahead ? `You still have ${plural(dropped, 'commit')} from the old version` : `Of your ${plural(ahead, 'commit')} to push, ${dropped === 1 ? '1 is' : `${dropped} are`} from the old version`;
    return `Someone changed the history of this branch on the remote. ${which}, and pulling would bring ${dropped === 1 ? 'it' : 'them'} back.`;
  }
  if (ahead > 0 && behind > 0) {
    return `You have ${plural(ahead, 'commit')} to push, and the remote has ${plural(behind, 'new commit')}.`;
  }
  if (ahead > 0) return `You have ${plural(ahead, 'commit')} to push.`;
  if (behind > 0) return `The remote has ${plural(behind, 'new commit')}.`;
  return `Up to date with ${head.upstream}.`;
}

/** Without what Git writes above the lines of a file. Only names the files when there’s more than one. */
export function patchLines(patch: string): string[] {
  const files = patch.trimEnd().split(/^diff --git .*\n/m).slice(1);
  return files.flatMap((file) => {
    const lines = file.replace(/\n$/, '').split('\n');
    const start = lines.findIndex((line) => line.startsWith('@@'));
    const names = lines.slice(0, start).flatMap((line) => /^(?:---|\+\+\+) "?[ab]\/(.*?)"?\t?$/.exec(line)?.[1] ?? []);
    return [...(files.length > 1 ? [names.at(-1)!] : []), ...lines.slice(start)];
  });
}
