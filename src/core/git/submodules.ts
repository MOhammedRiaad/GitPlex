import { access, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { hidePassword } from '../../shared/quote';
import type { CommitSummary, InProgressKind, Submodule } from '../../shared/types';
import type { Repository } from './repository';
import { isPathInside, resolveContained } from './safePath';

/** Other repositories inside this one, at an exact version. Git calls them submodules. */

interface Entry {
  name: string;
  path: string;
  url: string;
}

const NONE = { items: [] as CommitSummary[], total: 0 };

/** Parses `git config -z --get-regexp` on a .gitmodules file. */
export function parseModules(output: string): Entry[] {
  const entries = new Map<string, Entry>();
  for (const record of output.split('\0')) {
    const match = /^submodule\.(.+)\.(path|url)\n(.*)$/s.exec(record);
    if (!match) continue;
    const [, name, key, value] = match as unknown as [string, string, 'path' | 'url', string];
    const entry = entries.get(name) ?? { name, path: '', url: '' };
    entries.set(name, { ...entry, [key]: value });
  }
  // The file comes with the project, so don’t trust it to stay inside the project.
  return [...entries.values()].filter(
    ({ path }) => path !== '' && !/^([a-zA-Z]:|[\\/])/.test(path) && !path.split(/[\\/]/).includes('..'),
  );
}

/** Submodules that the project lists and the index has, with the commit it asks for. */
async function recordedModules(repo: Repository): Promise<(Entry & { recorded: string })[]> {
  if (!(await exists(join(repo.root, '.gitmodules')))) return [];
  const { stdout } = await repo.read(['config', '--file', '.gitmodules', '-z', '--get-regexp', '^submodule\\.'], {
    okCodes: [0, 1],
  });
  const entries = parseModules(stdout);
  if (entries.length === 0) return [];
  const listed = await repo.read(['ls-files', '--stage', '-z', '--', ...entries.map((entry) => entry.path)], {
    env: { GIT_LITERAL_PATHSPECS: '1' },
  });
  const commits = new Map(
    listed.stdout.split('\0').flatMap((line) => {
      const match = /^160000 ([0-9a-f]+) \d\t(.+)$/s.exec(line);
      return match ? [[match[2]!, match[1]!] as const] : [];
    }),
  );
  return entries.flatMap((entry) => {
    const recorded = commits.get(entry.path);
    return recorded ? [{ ...entry, recorded }] : [];
  });
}

/** Folders of submodules that weren’t downloaded yet. Cheap enough to ask after every change. */
export async function missingSubmodules(repo: Repository): Promise<string[]> {
  const modules = await recordedModules(repo);
  const downloaded = await Promise.all(
    modules.map(async ({ path }) => {
      const check = await resolveContained(repo.root, path, { noFollowLeaf: true });
      return check.inside && (await exists(join(check.path, '.git')));
    }),
  );
  return modules.filter((_, index) => !downloaded[index]).map(({ path }) => path);
}

/** What the planner needs to know about a submodule. */
export interface SubmoduleFacts extends Submodule {
  /** The project uses another address than the one this computer remembers. */
  addressChanged: boolean;
  /** Commits that only its current position holds on to. */
  orphans: { items: CommitSummary[]; total: number };
  /** Files Git ignores there, which nothing could bring back. */
  ignored: string[];
  inProgress: InProgressKind | null;
}

export async function readSubmodules(repo: Repository): Promise<SubmoduleFacts[]> {
  const [modules, addresses] = await Promise.all([recordedModules(repo), rememberedAddresses(repo)]);
  const result: SubmoduleFacts[] = [];
  // One after the other, because each one starts several processes.
  for (const { name, path, url, recorded } of modules) {
    const remembered = addresses.get(name);
    // Git remembers relative addresses as complete ones, so there’s no telling whether they changed.
    const addressChanged = remembered !== undefined && remembered !== url && !/^\.\.?\//.test(url);
    const safeUrl = hidePassword(url);
    const module = await open(repo, path);
    if (!module) {
      const nothing = { branch: null, changes: 0, orphans: NONE, ignored: [], inProgress: null };
      result.push({ path, url: safeUrl, status: 'missing', addressChanged, ...nothing });
      continue;
    }
    const [status, inProgress, ignored, known] = await Promise.all([
      module.status(),
      module.inProgress(),
      module.ignored(),
      module.resolve(recorded),
    ]);
    const { head } = status;
    const moved = head.oid !== null && head.oid !== recorded;
    const kept = ['--branches', '--tags', '--remotes', ...(known ? [known] : [])];
    const changed = [...status.staged, ...status.unstaged, ...status.conflicted].map((file) => file.path);
    result.push({
      path,
      url: safeUrl,
      status: moved ? 'different' : 'recorded',
      branch: head.branch,
      changes: new Set(changed).size,
      addressChanged,
      orphans: moved ? await module.commits([head.oid!, '--not', ...kept]) : NONE,
      ignored,
      inProgress,
    });
  }
  return result;
}

/** Without its own Git folder, Git would answer for the project around it. */
async function open(repo: Repository, path: string): Promise<Repository | null> {
  const check = await resolveContained(repo.root, path, { noFollowLeaf: true });
  if (!check.inside) return null;
  const folder = check.path;
  const info = await lstat(folder).catch(() => null);
  if (!info?.isDirectory()) return null;
  if (!(await exists(join(folder, '.git')))) return null;
  const module = await repo.at(folder).catch(() => null);
  if (!module) return null;
  const [repoReal, root, expected] = await Promise.all([realpath(repo.root), realpath(module.root), realpath(folder)]);
  return root === expected && isPathInside(repoReal, root) ? module : null;
}

async function rememberedAddresses(repo: Repository): Promise<Map<string, string>> {
  const { stdout } = await repo.read(['config', '--local', '-z', '--get-regexp', '^submodule\\..*\\.url$'], {
    okCodes: [0, 1],
  });
  return new Map(
    stdout.split('\0').flatMap((record) => {
      const match = /^submodule\.(.+)\.url\n(.*)$/s.exec(record);
      return match ? [[match[1]!, match[2]!] as const] : [];
    }),
  );
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
