import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { GitError } from './errors';
import type { Repository } from './repository';
import type { GitRunner } from './runner';
import { exists } from './worktrees';

/** A whole project in one file: every branch and tag, with the history. Git calls that a bundle. */

export function backupName(project: string, now: Date): string {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  return `${project.replace(/[^\p{L}\p{N}._-]+/gu, '-')}-${day}.bundle`;
}

/** What a backup leaves out, or null when it has everything. */
export async function saveBackup(repo: Repository, target: string, signal?: AbortSignal): Promise<string | null> {
  if (await repo.shallow()) {
    throw new Error('Older commits aren’t on your computer, so a backup wouldn’t be complete. Get the full history first.');
  }
  const [head, { refs, notes }, { staged, unstaged, conflicted }, stashes, large] = await Promise.all([
    repo.resolve('HEAD'),
    repo.refsAndNotes(),
    repo.status(),
    repo.stashes(),
    exists(join(repo.commonDir, 'lfs/objects')),
  ]);
  if (!head && !refs.some((ref) => ref.kind !== 'remote')) throw new Error('There’s nothing to save yet. Make your first commit.');
  // Naming what goes in leaves out restore points, which can hold files that were never committed.
  const what = ['--branches', '--tags', ...(head ? ['HEAD'] : [])];
  // A file that’s only half there would look like a finished one.
  const part = `${target}.part`;
  try {
    await repo.run(['bundle', 'create', part, ...what], { signal });
    await rename(part, target);
  } finally {
    await rm(part, { force: true });
    await rm(`${part}.lock`, { force: true });
  }
  const missing = [
    staged.length + unstaged.length + conflicted.length > 0 && 'changes you haven’t committed',
    stashes.length > 0 && 'stashes',
    notes !== null && 'notes on commits',
    large && 'large files in Git LFS',
  ].filter((item) => item !== false);
  return missing.length === 0 ? null : `It doesn’t have ${joinWords(missing)}.`;
}

function joinWords(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
}

/** Creates a project from a backup, in a new folder next to others. Returns its path. */
export async function openBackup(runner: GitRunner, file: string, parent: string, signal?: AbortSignal): Promise<string> {
  const heads = await readHeads(runner, file, parent);
  const name = basename(file).replace(/\.[^.]+$/, '').replace(/-\d{4}-\d\d-\d\d$/, '') || 'project';
  const folder = await newFolder(parent, name);
  try {
    // From now on, everything happens in a folder that nobody else uses.
    await runner.run(folder, ['init', '--quiet'], { signal });
    const everything = ['refs/heads/*:refs/heads/*', 'refs/tags/*:refs/tags/*'];
    await runner.run(folder, ['fetch', '--quiet', '--update-head-ok', file, ...everything], { signal });
    const branch = currentBranch(heads);
    if (branch) await runner.run(folder, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
    else if (heads.head) {
      await runner.run(folder, ['fetch', '--quiet', file, 'HEAD'], { signal });
      await runner.run(folder, ['update-ref', '--no-deref', 'HEAD', heads.head]);
    }
    // Large files aren’t in there, so leave placeholders instead of failing.
    if (branch || heads.head) await runner.run(folder, ['reset', '--quiet', '--hard'], { signal, env: { GIT_LFS_SKIP_SMUDGE: '1' } });
    return folder;
  } catch (error) {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (error instanceof GitError && /prerequisite/i.test(error.stderr)) {
      throw new Error('This file only has the newest commits, and needs a project that has the older ones.', { cause: error });
    }
    throw error;
  }
}

interface Heads {
  /** The commit that was checked out. */
  head: string | null;
  branches: Map<string, string>;
}

async function readHeads(runner: GitRunner, file: string, cwd: string): Promise<Heads> {
  const { stdout, code } = await runner.read(cwd, ['bundle', 'list-heads', file], { okCodes: [0, 1, 128] });
  const lines = stdout.split('\n').flatMap((line) => {
    const space = line.indexOf(' ');
    return space === -1 ? [] : [[line.slice(0, space), line.slice(space + 1)] as const];
  });
  if (code !== 0 || lines.length === 0) throw new Error(`“${basename(file)}” isn’t a backup from Git.`);
  return {
    head: lines.find(([, name]) => name === 'HEAD')?.[0] ?? null,
    branches: new Map(lines.flatMap(([oid, name]) => (name.startsWith('refs/heads/') ? [[name.slice(11), oid] as const] : []))),
  };
}

/** The file only says which commit was checked out, and several branches can be there. */
export function currentBranch({ head, branches }: Heads): string | null {
  const names = [...branches.keys()].filter((name) => head === null || branches.get(name) === head);
  return ['main', 'master'].find((name) => names.includes(name)) ?? names[0] ?? null;
}

async function newFolder(parent: string, name: string): Promise<string> {
  for (let count = 1; count <= 100; count++) {
    const folder = join(parent, count === 1 ? name : `${name}-${count}`);
    try {
      await mkdir(folder);
      return folder;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`There are too many folders named “${name}” in “${basename(dirname(join(parent, name)))}”.`);
}
