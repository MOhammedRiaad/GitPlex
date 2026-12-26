import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Health } from '../../shared/types';
import type { Repository } from './repository';

/** Finds damaged or missing parts of the history, for example after a power cut or on a failing disk. */

/** Git’s own shortcuts through the history. They only repeat what’s in it, so the check is better off without them. */
const NO_SHORTCUTS = ['-c', 'core.commitGraph=false', '-c', 'core.multiPackIndex=false'];
const CHECK = [...NO_SHORTCUTS, 'fsck', '--full', '--no-dangling', '--name-objects', '--no-progress'];
/** The exit code adds up what it found, so it says less than the output. */
const ANY_CODE = [...Array.from({ length: 64 }, (_, code) => code), 128];
const MAX_LISTED = 50;
const MAX_DETAILS = 20_000;

export interface Missing {
  type: string;
  oid: string;
  /** How to get there, such as “refs/heads/main~2” and “dir/a.txt”. An empty start is the staging area, and a path that of another working folder. */
  start: string | null;
  path: string | null;
}

export interface Damage {
  missing: Missing[];
  /** Damaged files, as Git names them. */
  loose: string[];
  /** Without the ending, because each is several files. */
  packs: string[];
  /** Branches and the like that point to nothing. */
  refs: string[];
  index: boolean;
  /** Files that only make Git faster, and that it can make again. */
  shortcuts: boolean;
  /** Oddities that don’t hurt, such as log entries about commits that were cleaned up. */
  harmless: number;
  /** Git stops at some damage, so there may be more. */
  complete: boolean;
  output: string;
}

const ALL_LOOSE = [
  /: object corrupt or missing: (.+)$/gm,
  /: hash-path mismatch, found at: (.+)$/gm,
  /^error: hash mismatch for (.+) \(expected /gm,
  /^error: object file (.+) is empty$/gm,
  /^(?:error|fatal): loose object [0-9a-f]+ \(stored in (.+)\) is corrupt$/gm,
];
const ALL_PACKS = [
  /^error: (.+)\.pack pack checksum mismatch$/gm,
  / from (.+)\.pack at offset /gm,
  /\(stored in (.+)\.pack\) is corrupt$/gm,
  /^error: (?:packfile|index file|non-monotonic index|reverse-index file) (.+)\.(?:pack|idx|rev)(?: .*)?$/gm,
  /^error: (?:packed [0-9a-f]+ from|Packfile index for) (.+)\.pack /gm,
  /rev-index for pack '(.+)\.pack'$/gm,
];

/** Newer versions of Git also look at what’s staged in the other working folders. */
const OTHER_INDEX = /^((?:[A-Za-z]:)?[\\/].*?[\\/]index):(.*)$/;

export function parseCheck(stdout: string, stderr: string): Damage {
  const all = (patterns: RegExp[]) => [...new Set(patterns.flatMap((pattern) => [...stderr.matchAll(pattern)].map((match) => match[1]!)))];
  const missing = [...stdout.matchAll(/^missing (blob|tree|commit|tag) ([0-9a-f]{40,64})(?: \((.*)\))?$/gm)].map(([, type, oid, name]): Missing => {
    const other = name === undefined ? null : OTHER_INDEX.exec(name);
    if (other) return { type: type!, oid: oid!, start: other[1]!, path: other[2]! };
    const colon = name?.indexOf(':') ?? -1;
    return { type: type!, oid: oid!, start: name === undefined ? null : colon === -1 ? name : name.slice(0, colon), path: colon === -1 ? null : name!.slice(colon + 1) };
  });
  const odd = new Set(stderr.split('\n').filter((line) => /^error: .+: invalid reflog entry |^(?:error|warning) in (?:commit|tree|blob|tag) /.test(line)));
  return {
    missing,
    loose: all(ALL_LOOSE).filter((path) => /objects[\\/][0-9a-f]{2}[\\/][0-9a-f]{38,62}$/.test(path)),
    packs: all(ALL_PACKS),
    refs: all([/^error: (refs\/.+): (?:badRefContent|invalid sha1 pointer|not a commit)/gm]),
    index: /index file (?:smaller than expected|corrupt)|bad (?:index file )?(?:sha1 )?signature|index uses \S+ extension|unordered stage entries/i.test(stderr),
    shortcuts: false,
    harmless: odd.size,
    complete: !/^fatal: /m.test(stderr),
    output: `${stdout}${stderr}`.trim(),
  };
}

export async function checkForDamage(repo: Repository, signal?: AbortSignal): Promise<Damage> {
  const { stdout, stderr } = await repo.read(CHECK, { okCodes: ANY_CODE, signal, wholeTree: true });
  const damage = parseCheck(stdout, stderr);
  const all = { ...damage, packs: [...new Set([...damage.packs, ...(await packsWithoutIndex(repo))])] };
  // Missing commits would make these look damaged too.
  return isFine(all) ? { ...all, shortcuts: await damagedShortcuts(repo, signal) } : all;
}

const isFine = ({ missing, loose, packs, refs, index, complete }: Damage) => complete && !index && [missing, loose, packs, refs].every((list) => list.length === 0);

/** In a folder of the repository. `commit-graphs` is a folder itself. */
export const SHORTCUTS = ['objects/info/commit-graph', 'objects/info/commit-graphs', 'objects/pack/multi-pack-index'];

async function damagedShortcuts(repo: Repository, signal?: AbortSignal): Promise<boolean> {
  const there = await Promise.all(SHORTCUTS.map((path) => access(join(repo.commonDir, path)).then(() => true, () => false)));
  const checks = [...(there[0] || there[1] ? [['commit-graph', 'verify']] : []), ...(there[2] ? [['multi-pack-index', 'verify']] : [])];
  const results = await Promise.all(checks.map((args) => repo.read(args, { okCodes: ANY_CODE, signal, wholeTree: true })));
  return results.some(({ code }) => code !== 0);
}

/** Git doesn’t see these at all. */
export async function packsWithoutIndex(repo: Repository): Promise<string[]> {
  const folder = join(repo.commonDir, 'objects/pack');
  const names = new Set(await readdir(folder).catch(() => []));
  return [...names].filter((name) => /^pack-[0-9a-f]+\.pack$/.test(name) && !names.has(name.replace(/pack$/, 'idx'))).map((name) => join(folder, name.slice(0, -5)));
}

const oidOf = (path: string) => path.slice(-70).replace(/^.*objects[\\/]/, '').replace(/[\\/]/, '');

/** Says in words what’s affected. */
export async function describeDamage(repo: Repository, damage: Damage): Promise<Omit<Health, 'fixed' | 'kept' | 'trouble'>> {
  const logs = new Map<string, Promise<string>>();
  /** Git names some of them by the time in the log, which several commits can share. */
  const startsOf = async (start: string): Promise<string[]> => {
    const [, ref, time, rest] = /^(.+)@\{(\d+)\}(.*)$/.exec(start) ?? [];
    if (!ref || ref.split('/').includes('..')) return [start];
    const log = logs.get(ref) ?? readFile(join(ref === 'HEAD' ? repo.gitDir : repo.commonDir, 'logs', ref), 'utf8').catch(() => '');
    logs.set(ref, log);
    const oids = [...(await log).matchAll(/^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) .*> (\d+) [-+]\d{4}(?:\t|$)/gm)].filter((entry) => entry[3] === time).flatMap((entry) => [entry[2]!, entry[1]!]);
    return [...new Set(oids)].slice(0, 20).map((oid) => `${oid}${rest}`);
  };
  const subjectOf = async ({ start, path, oid }: Missing) => {
    for (const revision of await startsOf(start!)) {
      if ((await repo.objectAt(`${revision}:${path!.replace(/\/$/, '')}`)) !== oid) continue;
      const commit = await repo.find(revision).catch(() => null);
      if (commit) return commit.subject || '(no message)';
    }
    return null;
  };
  const lost = new Set(damage.missing.map(({ oid }) => oid));
  const others = [...new Set(damage.loose.map(oidOf))].filter((oid) => !lost.has(oid));
  const { stdout: refs } = await repo.read(['for-each-ref', '--format=%(objectname) %(refname)'], { okCodes: ANY_CODE });
  const latest = others.map((oid) => new RegExp(`^${oid} refs/heads/(.+)$`, 'm').exec(refs)?.[1] ?? null);
  const unnamed = latest.filter((branch) => branch === null).length;
  const listed = await Promise.all(
    damage.missing.slice(0, MAX_LISTED).map(async (part) => {
      const { type, start, path } = part;
      if (type === 'commit') return 'A commit in the history';
      if (type === 'tag') return 'The description of a tag';
      if (start === null || path === null) return type === 'tree' ? 'A folder in an older version' : 'A file in an older version';
      // Git looks at the list of staged files first, but that also has every file without changes.
      if (start === '') return (await repo.objectAt(`HEAD:${path}`)) === part.oid ? `${path}, in the latest version` : `${path}, as you staged it`;
      if (OTHER_INDEX.test(`${start}:`)) return `${path}, as it’s staged in another working folder`;
      const subject = await subjectOf(part);
      const what = type === 'tree' ? (path === '' ? 'The list of all files' : `The folder ${path.replace(/\/$/, '')}`) : path;
      return subject === null ? `${what}, in an older version` : `${what}, as it was in “${subject}”`;
    }),
  );
  const problems = [
    ...damage.refs.map((ref) => (ref.startsWith('refs/heads/') ? `The branch “${ref.slice(11)}”, which doesn’t say where it is anymore` : `The name “${ref.replace(/^refs\//, '')}”, which points to nothing`)),
    ...(damage.index ? ['The list of staged files, which can’t be read'] : []),
    ...(damage.shortcuts ? ['A file that makes Git faster'] : []),
    ...damage.packs.map(() => 'A file that holds many parts of the history'),
    ...latest.filter((branch) => branch !== null).map((branch) => `The latest commit of “${branch}”`),
    ...new Set(listed),
    // When Git got to the end, it would have said that they’re missing somewhere.
    ...(unnamed === 0 ? [] : [`${unnamed === 1 ? 'A damaged part' : `${unnamed} damaged parts`} of the history${damage.complete ? ', which nothing uses' : ''}`]),
  ];
  return {
    problems,
    more: Math.max(0, damage.missing.length - MAX_LISTED),
    complete: damage.complete,
    harmless: damage.harmless,
    remotes: await repo.remotes(),
    details: damage.output.slice(0, MAX_DETAILS),
  };
}

export async function readHealth(repo: Repository, signal?: AbortSignal): Promise<Health> {
  return { ...(await describeDamage(repo, await checkForDamage(repo, signal))), fixed: [], kept: null, trouble: null };
}
