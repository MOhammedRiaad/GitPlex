import type { CommitSummary, ConflictKind, FileChange, FileChangeKind, HeadState, Ref, Stash } from '../../shared/types';

const NUL = '\0';

export interface ParsedStatus {
  head: HeadState;
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: FileChange[];
}

export const STATUS_ARGS = [
  'status',
  '--porcelain=v2',
  '--branch',
  '-z',
  '--untracked-files=all',
  '--find-renames',
] as const;

/** Parses the output of STATUS_ARGS. */
export function parseStatus(output: string): ParsedStatus {
  const head: HeadState = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0, upstreamGone: false };
  const staged: FileChange[] = [];
  const unstaged: FileChange[] = [];
  const conflicted: FileChange[] = [];
  let sawAheadBehind = false;

  const records = output.split(NUL);
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    switch (record[0]) {
      case '#': {
        const [, key, ...rest] = record.split(' ');
        const value = rest.join(' ');
        if (key === 'branch.oid') head.oid = value === '(initial)' ? null : value;
        else if (key === 'branch.head') head.branch = value === '(detached)' ? null : value;
        else if (key === 'branch.upstream') head.upstream = value;
        else if (key === 'branch.ab') {
          sawAheadBehind = true;
          head.ahead = Number(rest[0]);
          head.behind = Math.abs(Number(rest[1]));
        }
        break;
      }
      case '1':
      case '2': {
        const isRename = record[0] === '2';
        const fields = record.split(' ');
        const xy = fields[1]!;
        const path = fields.slice(isRename ? 9 : 8).join(' ');
        const origPath = isRename ? records[++i] : undefined;
        const submodule = fields[2]!.startsWith('S');
        const add = (list: FileChange[], code: string) => {
          if (code === '.') return;
          const kind = kindFromCode(code);
          const change: FileChange = { path, kind };
          if (origPath !== undefined && (kind === 'renamed' || kind === 'copied')) change.origPath = origPath;
          if (submodule) change.submodule = true;
          list.push(change);
        };
        add(staged, xy[0]!);
        add(unstaged, xy[1]!);
        break;
      }
      case 'u': {
        const fields = record.split(' ');
        const conflict = CONFLICTS[fields[1]!] ?? 'both-changed';
        const submodule = fields[2]!.startsWith('S');
        conflicted.push({ path: fields.slice(10).join(' '), kind: 'conflicted', conflict, ...(submodule ? { submodule: true } : {}) });
        break;
      }
      case '?':
        unstaged.push({ path: record.slice(2), kind: 'untracked' });
        break;
    }
  }

  head.upstreamGone = head.upstream !== null && head.oid !== null && !sawAheadBehind;
  return { head, staged, unstaged, conflicted };
}

const CONFLICTS: Record<string, ConflictKind> = {
  UU: 'both-changed',
  AA: 'both-added',
  DD: 'both-deleted',
  AU: 'added-here',
  UA: 'added-there',
  DU: 'deleted-here',
  UD: 'deleted-there',
};

function kindFromCode(code: string): FileChangeKind {
  switch (code) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    case 'T':
      return 'typechange';
    case 'U':
      return 'conflicted';
    default:
      return 'modified';
  }
}

export const REF_FORMAT = [
  '%(refname)',
  '%(objectname)',
  '%(*objectname)',
  '%(objecttype)',
  '%(*objecttype)',
  '%(symref)',
  '%(upstream:short)',
  '%(upstream:track,nobracket)',
  '%(HEAD)',
].join('%00');

/** Parses `git for-each-ref --format=REF_FORMAT`. Leaves out refs that don’t point at a commit. */
export function parseRefs(output: string): Ref[] {
  const refs: Ref[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line === '') continue;
    const [fullName, oid, peeled, type, peeledType, symref, upstream, track, headMark] = line.split(NUL) as [
      string,
      ...string[],
    ];
    if (symref || (type !== 'commit' && peeledType !== 'commit')) continue;
    const location = describeRef(fullName);
    if (!location) continue;

    const ref: Ref = { ...location, fullName, oid: peeled || oid! };
    if (headMark?.trim() === '*') ref.isHead = true;
    if (location.kind === 'local' && upstream) {
      ref.upstream = upstream;
      ref.upstreamGone = track === 'gone';
      ref.ahead = Number(/ahead (\d+)/.exec(track ?? '')?.[1] ?? 0);
      ref.behind = Number(/behind (\d+)/.exec(track ?? '')?.[1] ?? 0);
    }
    refs.push(ref);
  }
  return refs;
}

function describeRef(fullName: string): Pick<Ref, 'kind' | 'name'> | null {
  const prefixes = [
    ['refs/heads/', 'local'],
    ['refs/remotes/', 'remote'],
    ['refs/tags/', 'tag'],
  ] as const;
  for (const [prefix, kind] of prefixes) {
    if (fullName.startsWith(prefix)) return { kind, name: fullName.slice(prefix.length) };
  }
  return null;
}

export const LOG_FORMAT = '%H%x00%P%x00%an%x00%ae%x00%at%x00%s';
const LOG_FIELDS = 6;

/** Parses `git log -z --format=LOG_FORMAT`. */
export function parseLog(output: string): CommitSummary[] {
  if (output === '') return [];
  const fields = output.split(NUL);
  if (fields.at(-1) === '' && fields.length % LOG_FIELDS === 1) fields.pop();
  const commits: CommitSummary[] = [];
  for (let i = 0; i + LOG_FIELDS <= fields.length; i += LOG_FIELDS) {
    const [oid, parents, author, email, date, subject] = fields.slice(i, i + LOG_FIELDS) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    commits.push({
      oid,
      parents: parents === '' ? [] : parents.split(' '),
      author,
      email,
      date: Number(date),
      subject,
    });
  }
  return commits;
}

/** A stash with the text Git stores for it, which is needed to put it back exactly. */
export interface StoredStash extends Stash {
  message: string;
}

export const STASH_FORMAT = '%H%x00%ct%x00%gs';

/** Parses `git log -g -z --format=STASH_FORMAT refs/stash`. */
export function parseStashes(output: string): StoredStash[] {
  const fields = output.split(NUL);
  const stashes: StoredStash[] = [];
  for (let i = 0; i + 3 <= fields.length; i += 3) {
    const [oid, date, message] = fields.slice(i, i + 3) as [string, string, string];
    // Git writes “WIP on main: 1a2b3c4 Subject” without a name, and “On main: Name” with one.
    const match = /^(WIP on|On) (.+?): (.*)$/s.exec(message);
    const branch = match && match[2] !== '(no branch)' ? match[2]! : null;
    const name = match ? (match[1] === 'On' ? match[3]! : null) : message;
    stashes.push({ oid, date: Number(date), message, branch, name: name || null });
  }
  return stashes;
}

/** Parses `--name-status -z` output. */
export function parseNameStatus(output: string): FileChange[] {
  const fields = output.split(NUL);
  const files: FileChange[] = [];
  let i = 0;
  while (i < fields.length && fields[i] !== '') {
    const kind = kindFromCode(fields[i++]![0]!);
    if (kind === 'renamed' || kind === 'copied') {
      const origPath = fields[i++]!;
      files.push({ path: fields[i++]!, origPath, kind });
    } else {
      files.push({ path: fields[i++]!, kind });
    }
  }
  return files;
}

export interface TreeChange {
  path: string;
  /** Mode in the first tree. 000000 means the path is absent there. */
  oldMode: string;
  /** Mode and object in the second tree. */
  mode: string;
  oid: string;
}

/** Parses `git diff-tree -r -z --raw --no-renames A B`. */
export function parseRawDiff(output: string): TreeChange[] {
  const fields = output.split(NUL);
  const changes: TreeChange[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, mode, , oid] = fields[i]!.slice(1).split(' ') as [string, string, string, string];
    changes.push({ path: fields[i + 1]!, oldMode, mode, oid });
  }
  return changes;
}

export function parseGitVersion(output: string): [number, number, number] {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

export function versionAtLeast(version: readonly number[], major: number, minor: number): boolean {
  return version[0]! > major || (version[0] === major && version[1]! >= minor);
}
