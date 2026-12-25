import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BisectState } from '../../shared/types';
import type { Repository } from './repository';

/** Everything Git keeps about a search for a broken commit, so that undo can put it back. */
export interface BisectSnapshot {
  /** Files in the Git folder, by name. */
  files: Record<string, string>;
  refs: Record<string, string>;
}

const FILES = [
  'BISECT_START',
  'BISECT_LOG',
  'BISECT_TERMS',
  'BISECT_NAMES',
  'BISECT_ANCESTORS_OK',
  'BISECT_EXPECTED_REV',
  'BISECT_FIRST_PARENT',
  'BISECT_HEAD',
];
const REF_PREFIX = 'refs/bisect/';
/** Enough to notice that every remaining commit was skipped. */
const MAX_SUSPECTS = 1000;

export async function readBisectSnapshot(repo: Repository): Promise<BisectSnapshot | null> {
  if (!(await isBisecting(repo))) return null;
  const [contents, refs] = await Promise.all([
    Promise.all(FILES.map((name) => readFile(join(repo.gitDir, name), 'utf8').catch(() => null))),
    readBisectRefs(repo),
  ]);
  const files = Object.fromEntries(FILES.flatMap((name, index) => (contents[index] === null ? [] : [[name, contents[index]!]])));
  return { files, refs };
}

export function sameBisect(a: BisectSnapshot | null, b: BisectSnapshot | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Puts back what `readBisectSnapshot` read. Null means that no search is going on. */
export async function writeBisectSnapshot(repo: Repository, target: BisectSnapshot | null): Promise<void> {
  const current = await readBisectRefs(repo);
  const wanted = target?.refs ?? {};
  const commands = [
    ...Object.keys(current).filter((ref) => !(ref in wanted)).map((ref) => `delete ${ref}\n`),
    ...Object.entries(wanted).map(([ref, oid]) => `update ${ref} ${oid}\n`),
  ];
  if (commands.length > 0) await repo.run(['update-ref', '--stdin'], { stdin: commands.join('') });
  await Promise.all(
    FILES.map((name) => {
      const path = join(repo.gitDir, name);
      const content = target?.files[name];
      return content === undefined ? rm(path, { force: true }) : writeFile(path, content);
    }),
  );
}

export async function readBisectState(repo: Repository): Promise<BisectState | null> {
  if (!(await isBisecting(repo))) return null;
  const read = (name: string) => readFile(join(repo.gitDir, name), 'utf8').catch(() => '');
  const [start, termsFile, refs, current] = await Promise.all([
    read('BISECT_START'),
    read('BISECT_TERMS'),
    readBisectRefs(repo),
    repo.find('HEAD'),
  ]);
  const [badTerm, goodTerm] = termsFile.split('\n');
  const terms = { bad: badTerm || 'bad', good: goodTerm || 'good' };
  const startingWith = (prefix: string) =>
    Object.entries(refs)
      .filter(([ref]) => ref.startsWith(`${REF_PREFIX}${prefix}-`))
      .map(([, oid]) => oid);
  const bad = refs[`${REF_PREFIX}${terms.bad}`] ?? null;
  const good = startingWith(terms.good);
  const skipped = startingWith('skip');
  const state = { start: start.trim(), terms, bad, good, skipped, current, suspects: 0, checksLeft: 0, result: null };
  // Someone can start in a terminal and give the two ends later.
  if (!bad || good.length === 0) return state;

  const range = [bad, '--not', ...good];
  const { stdout } = await repo.read(['rev-list', '--bisect-vars', ...range, '--']);
  const suspects = Number(/^bisect_all=(\d+)$/m.exec(stdout)?.[1] ?? 0);
  const checksLeft = Number(/^bisect_steps=(\d+)$/m.exec(stdout)?.[1] ?? 0) + 1;
  return { ...state, suspects, checksLeft, result: await findResult(repo, bad, skipped, suspects, range) };
}

async function findResult(
  repo: Repository,
  bad: string,
  skipped: readonly string[],
  suspects: number,
  range: readonly string[],
): Promise<BisectState['result']> {
  if (suspects === 0 || suspects > skipped.length + 1 || suspects > MAX_SUSPECTS) return null;
  const { items } = await repo.commits(range, suspects);
  const untested = items.filter(({ oid }) => oid !== bad && !skipped.includes(oid));
  return untested.length === 0 ? items : null;
}

function isBisecting(repo: Repository): Promise<boolean> {
  return access(join(repo.gitDir, 'BISECT_LOG')).then(
    () => true,
    () => false,
  );
}

async function readBisectRefs(repo: Repository): Promise<Record<string, string>> {
  const { stdout } = await repo.read(['for-each-ref', '--format=%(refname) %(objectname)', REF_PREFIX]);
  return Object.fromEntries(
    stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' ') as [string, string]),
  );
}
