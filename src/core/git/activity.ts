import type { Activity, ActivityPeriod, ActivityPerson } from '../../shared/types';
import type { Repository } from './repository';

/** What happened in a project over a while: how many commits, by whom, when, and in which files. */

/** Enough for years of most projects, and read in a few seconds. */
export const MAX_COMMITS = 20_000;
const MAX_PEOPLE = 500;
const MAX_FILES = 20;
/** More bars than this aren’t readable, so several weeks share one. */
const MAX_BARS = 104;
const DAYS: Record<Exclude<ActivityPeriod, 'all'>, number> = { '30d': 30, '90d': 90, year: 365 };
const DAY = 24 * 60 * 60 * 1000;

export interface LoggedCommit {
  time: number;
  name: string;
  email: string;
  trailers: string;
  files: string[];
}

const START = '\x01';
const FORMAT = '%x01%ct%x00%aN%x00%aE%x00%(trailers:only,unfold)';

/** Reads `git log -z --name-only` as it arrives, one commit at a time. */
export function logReader(add: (commit: LoggedCommit) => void): { push(chunk: Buffer): void; end(): void } {
  let rest: Buffer[] = [];
  let header: string[] | null = null;
  let commit: LoggedCommit | null = null;
  const finish = () => {
    if (commit) add(commit);
    commit = null;
  };
  const field = (text: string) => {
    if (header) {
      header.push(text);
      if (header.length < 4) return;
      const [time, name, email, trailers] = header as [string, string, string, string];
      commit = { time: Number(time), name, email, trailers, files: [] };
      header = null;
    } else if (text.startsWith(START) && /^\d+$/.test(text.slice(START.length))) {
      finish();
      header = [text.slice(START.length)];
    } else if (commit) {
      // A line break separates the first file from the commit.
      const path = commit.files.length === 0 ? text.replace(/^\n/, '') : text;
      if (path) commit.files.push(path);
    }
  };
  return {
    push(chunk) {
      let from = 0;
      for (let at = chunk.indexOf(0); at >= 0; at = chunk.indexOf(0, from)) {
        rest.push(chunk.subarray(from, at));
        field(Buffer.concat(rest).toString('utf8'));
        rest = [];
        from = at + 1;
      }
      if (from < chunk.length) rest.push(chunk.subarray(from));
    },
    end: finish,
  };
}

/** The people named as co-authors, as “Name <email>”. */
export function coAuthors(trailers: string): string[] {
  return trailers.split('\n').flatMap((line) => {
    const [, name, email] = /^co-authored-by:\s*([^<>]*?)\s*<([^<>\s]*)>\s*$/i.exec(line) ?? [];
    return email ? [`${name} <${email}>`] : [];
  });
}

const identity = (text: string) => {
  const [, name = '', email = ''] = /^(.*?)\s*<([^<>]*)>$/.exec(text) ?? [];
  return { name: name || email, email };
};

/** Monday at midnight of the week a moment is in. */
function weekOf(time: number): Date {
  const day = new Date(time);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return day;
}

/** How many commits each week, or each few weeks, had. Weeks without any are there too. */
export function perWeek(times: readonly number[], from: number | null, now: number): Pick<Activity, 'weeks' | 'weeksPerBar'> {
  if (times.length === 0) return { weeks: [], weeksPerBar: 1 };
  const earliest = times.reduce((a, b) => Math.min(a, b), Infinity);
  const latest = times.reduce((a, b) => Math.max(a, b), now);
  const first = weekOf(from === null ? earliest : Math.min(from, earliest));
  // Days differ in length when the clocks change.
  const index = (time: number) => Math.round((weekOf(time).getTime() - first.getTime()) / (7 * DAY));
  const count = index(latest) + 1;
  const weeksPerBar = Math.ceil(count / MAX_BARS);
  const weeks = Array.from({ length: Math.ceil(count / weeksPerBar) }, (_, bar) => {
    const start = new Date(first);
    start.setDate(start.getDate() + bar * weeksPerBar * 7);
    return { start: Math.round(start.getTime() / 1000), commits: 0 };
  });
  for (const time of times) weeks[Math.floor(index(time) / weeksPerBar)]!.commits++;
  return { weeks, weeksPerBar };
}

export async function readActivity(
  repo: Repository,
  { period, ref }: { period: ActivityPeriod; ref: string | null },
  signal?: AbortSignal,
  { now = Date.now(), limit = MAX_COMMITS } = {},
): Promise<Activity> {
  const nothing: Activity = { commits: 0, cut: false, people: [], peopleTotal: 0, weeks: [], weeksPerBar: 1, files: [] };
  const tip = await repo.find(ref ?? 'HEAD');
  if (!tip) {
    if (ref) throw new Error('This branch doesn’t exist anymore. Choose another one.');
    return nothing;
  }
  const from = period === 'all' ? null : now - DAYS[period] * DAY;
  const times: number[] = [];
  const files = new Map<string, number>();
  /** Counted by address, and shown with the name used last. */
  const people = new Map<string, ActivityPerson>();
  /** Each commit’s people, before the names co-authors go by are looked up. */
  const commits: { author: string; others: string[] }[] = [];
  let read = 0;
  const reader = logReader((commit) => {
    if (++read > limit) return;
    times.push(commit.time * 1000);
    for (const path of new Set(commit.files)) files.set(path, (files.get(path) ?? 0) + 1);
    commits.push({ author: `${commit.name} <${commit.email}>`, others: coAuthors(commit.trailers) });
  });
  await repo.read(
    [
      'log',
      '-z',
      '--no-merges',
      '--no-renames',
      '--root',
      '--name-only',
      `--max-count=${limit + 1}`,
      ...(from === null ? [] : [`--max-age=${Math.floor(from / 1000)}`]),
      `--format=${FORMAT}`,
      tip.oid,
      '--',
    ],
    { signal, onStdout: (chunk) => reader.push(chunk) },
  );
  reader.end();

  // Git reads .mailmap for authors, but not for the names in messages.
  const others = [...new Set(commits.flatMap((commit) => commit.others))];
  const known = new Map<string, string>();
  if (others.length > 0) {
    const { stdout } = await repo.read(['check-mailmap', '--stdin'], { stdin: `${others.join('\n')}\n`, signal });
    stdout.split('\n').slice(0, others.length).forEach((line, index) => known.set(others[index]!, line.replace(/\r$/, '')));
  }
  for (const { author, others: named } of commits) {
    const counted = new Set<string>();
    for (const text of [author, ...named.map((other) => known.get(other) ?? other)]) {
      const { name, email } = identity(text);
      const key = email.toLowerCase() || name;
      if (counted.has(key)) continue;
      counted.add(key);
      const person = people.get(key);
      if (person) person.commits++;
      else people.set(key, { name, email, commits: 1 });
    }
  }

  const byName = [...people.values()].sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
  return {
    commits: times.length,
    cut: read > limit,
    people: byName.slice(0, MAX_PEOPLE),
    peopleTotal: byName.length,
    ...perWeek(times, from, now),
    files: [...files]
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .slice(0, MAX_FILES)
      .map(([path, count]) => ({ path, commits: count })),
  };
}
