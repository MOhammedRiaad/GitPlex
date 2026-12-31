import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Health } from '../../shared/types';
import { GitError } from './errors';
import { checkForDamage, type Damage, describeDamage, type Missing, SHORTCUTS } from './health';
import type { Repository } from './repository';
import { resolveContained } from './safePath';

/**
 * Repairs what `git fsck` finds. Nothing gets deleted: damaged files move to a folder of their own, and
 * everything that’s added has an ID that Git checks against its content.
 */

/** Each round can show damage that was hidden behind other damage. */
const MAX_ROUNDS = 12;
const MAX_PACK = 1024 * 1024 * 1024;
const FAILS = [0, 1, 128];

const INDEX_MOVED = 'Moved the list of staged files out of the way. Your files stayed as they are.';
const INDEX_MADE = 'Made a new list of staged files. Your files stayed as they are, and nothing is staged now.';

const isFile = (path: string) => lstat(path).then((info) => info.isFile(), () => false);

export async function repairProject(repo: Repository, { download }: { download: boolean }, signal?: AbortSignal, now = new Date()): Promise<Health> {
  const work = new Repair(repo, now, signal);
  let damage = await checkForDamage(repo, signal);
  let downloaded = !download;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    signal?.throwIfAborted();
    const shortcuts = await work.dropShortcuts(damage);
    const packs = await work.fixPacks(damage.packs);
    let changed = shortcuts || (await work.putAsideParts(damage.loose)) || packs.changed || (await work.useOwnFiles(damage.missing));
    if (!downloaded && (damage.missing.length > 0 || damage.loose.length > 0 || packs.aside.length > 0 || damage.refs.length > 0)) {
      downloaded = true;
      changed = (await work.download()) || changed;
    }
    // What was only in there is still worth getting out. The rest is already back.
    changed = (await work.salvage(packs.aside)) || changed;
    // Only once every part that can come back is there, because this chooses among them.
    if (!changed) changed = (await work.fixRefs(damage.refs)) || (await work.fixIndex(damage));
    if (!changed) break;
    damage = await checkForDamage(repo, signal);
  }
  return { ...(await describeDamage(repo, damage)), fixed: work.fixed, kept: work.kept, trouble: work.trouble };
}

class Repair {
  readonly fixed: string[] = [];
  kept: string | null = null;
  trouble: string | null = null;
  private readonly folder: string;
  private readonly tried = new Set<string>();

  constructor(
    private readonly repo: Repository,
    now: Date,
    private readonly signal: AbortSignal | undefined,
  ) {
    this.folder = join(repo.commonDir, 'gitplex-damaged', now.toISOString().replace(/\D/g, '').slice(0, 14));
  }

  private say(text: string) {
    if (!this.fixed.includes(text)) this.fixed.push(text);
  }

  /** Moves a file of the repository to where it does no harm. Git may name it from the top of the project. */
  private async putAside(name: string): Promise<string | null> {
    const file = isAbsolute(name) ? name : resolve(this.repo.root, name);
    for (const base of [this.repo.commonDir, this.repo.gitDir]) {
      const inside = relative(base, file);
      if (inside.startsWith('..') || isAbsolute(inside) || !(await resolveContained(base, inside)).inside) continue;
      if (!(await isFile(file))) return null;
      const target = join(this.folder, inside);
      try {
        await mkdir(dirname(target), { recursive: true });
        await rename(file, target);
      } catch {
        // Windows doesn’t move a file that a program has open, and a disk can be full.
        this.trouble = `GitPlex couldn’t move ${file} out of the way. Close other programs that use this project, make sure there’s space on the disk, and try again.`;
        return null;
      }
      this.kept = this.folder;
      return target;
    }
    // Shared with another project, so it isn’t for this one to change.
    return null;
  }

  /** Those mention every commit, so they’re wrong as soon as anything is missing. */
  async dropShortcuts({ shortcuts, missing, loose, packs }: Damage): Promise<boolean> {
    if (!shortcuts && missing.length + loose.length + packs.length === 0) return false;
    const names = SHORTCUTS.map((name) => join(this.repo.commonDir, name));
    const inside = await readdir(names[1]!).catch(() => []);
    let moved = false;
    for (const file of [...names, ...inside.map((name) => join(names[1]!, name))]) if (await this.putAside(file)) moved = true;
    if (moved && shortcuts) this.say('Moved a damaged file out of the way that only makes Git faster. Cleaning up makes it again.');
    return moved && shortcuts;
  }

  async putAsideParts(paths: readonly string[]): Promise<boolean> {
    let count = 0;
    for (const path of paths) if (await this.putAside(path)) count++;
    if (count > 0) this.say(`Moved ${count === 1 ? 'a damaged file' : `${count} damaged files`} out of the way.`);
    return count > 0;
  }

  /** Builds the index of a pack again, or moves it out of the way. Returns the ones that moved. */
  async fixPacks(packs: readonly string[]): Promise<{ changed: boolean; aside: string[] }> {
    const aside: string[] = [];
    let changed = false;
    for (const name of packs) {
      const pack = isAbsolute(name) ? name : resolve(this.repo.root, name);
      if (this.tried.has(pack)) continue;
      this.tried.add(pack);
      const info = await lstat(`${pack}.pack`).catch(() => null);
      if (!info) continue;
      if (await this.withTemporary((folder) => this.indexAgain(pack, folder))) {
        this.say('Built the table of contents of a large file with history again.');
        changed = true;
        continue;
      }
      if (info.size > MAX_PACK) {
        this.trouble = 'One damaged file is too large to repair here. Clone the project again, and copy your changes over.';
        continue;
      }
      const moved = await this.putAside(`${pack}.pack`);
      if (!moved) continue;
      for (const ending of ['idx', 'rev', 'bitmap', 'mtimes', 'keep', 'promisor']) await this.putAside(`${pack}.${ending}`);
      aside.push(moved);
      changed = true;
      this.say('Moved a damaged file with history out of the way.');
    }
    return { changed, aside };
  }

  private async indexAgain(pack: string, folder: string): Promise<boolean> {
    const index = join(folder, 'pack.idx');
    const { code } = await this.repo.run(['index-pack', '-o', index, `${pack}.pack`], { okCodes: FAILS, signal: this.signal });
    if (code !== 0) return false;
    // This one belongs to the old index.
    await this.putAside(`${pack}.rev`);
    await this.putAside(`${pack}.idx`);
    await rename(index, `${pack}.idx`);
    return true;
  }

  /** A folder on the same disk, so that moving files out of it is one step. */
  private async withTemporary<T>(work: (folder: string) => Promise<T>): Promise<T> {
    const folder = join(this.repo.commonDir, `gitplex-repair-${randomUUID()}`);
    await mkdir(folder);
    try {
      return await work(folder);
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }

  /** Gets the good parts out of a damaged pack. */
  async salvage(packs: readonly string[]): Promise<boolean> {
    for (const pack of packs) {
      await this.repo.run(['unpack-objects', '-q', '-r'], { stdin: await readFile(pack), okCodes: FAILS, signal: this.signal });
      this.say('Got the parts out of it that are still good.');
    }
    return packs.length > 0;
  }

  /** The file on disk can still be the version that’s missing. */
  async useOwnFiles(missing: readonly Missing[]): Promise<boolean> {
    const lost = new Set(missing.filter(({ type }) => type === 'blob').map(({ oid }) => oid));
    const named = [...new Set(missing.flatMap(({ type, path }) => (type === 'blob' && path ? [path] : [])))];
    let count = 0;
    for (const path of named) {
      const check = await resolveContained(this.repo.root, path, { noFollowLeaf: true });
      if (/[\r\n]/.test(path) || !check.inside || !(await isFile(check.path))) continue;
      const hash = async (...options: string[]) => (await this.repo.run(['hash-object', ...options, '--', path], { signal: this.signal })).stdout.trim();
      const oid = await hash();
      // Git wouldn’t write it again as long as the damaged one is still in its place.
      if (!lost.delete(oid) || (await isFile(join(this.repo.commonDir, 'objects', oid.slice(0, 2), oid.slice(2))))) continue;
      await hash('-w');
      count++;
    }
    if (count > 0) this.say(`Took ${count === 1 ? 'a missing part' : `${count} missing parts`} from your own files.`);
    return count > 0;
  }

  /**
   * Gets everything the remotes have. A normal fetch wouldn’t, because Git tells the server about commits
   * that it thinks are complete here.
   */
  async download(): Promise<boolean> {
    let changed = false;
    for (const remote of await this.repo.remotes()) {
      if (remote.startsWith('-')) continue;
      try {
        if (await this.withTemporary((folder) => this.downloadFrom(remote, folder))) changed = true;
        this.say(`Downloaded the history from ${remote}.`);
      } catch (error) {
        if (!(error instanceof GitError) || error.kind === 'cancelled') throw error;
        this.trouble = `GitPlex couldn’t download the history from ${remote}. ${error.message}`;
      }
    }
    return changed;
  }

  private async downloadFrom(remote: string, temporary: string): Promise<boolean> {
    const { stdout: format } = await this.repo.read(['config', 'extensions.objectFormat'], { okCodes: [0, 1] });
    await this.repo.run(['init', '--quiet', '--bare', '--template=', ...(format.trim() === 'sha256' ? ['--object-format=sha256'] : []), temporary], { signal: this.signal });
    // With the settings of this project, signing in works the same.
    const settings = [`include.path=${join(this.repo.commonDir, 'config').replaceAll('\\', '/')}`, `core.hooksPath=${temporary}/hooks`, 'core.bare=true', 'fetch.unpackLimit=1', 'gc.auto=0'];
    const refspecs = ['+refs/heads/*:refs/saved/heads/*', '+refs/tags/*:refs/saved/tags/*'];
    await this.repo.run(['--git-dir', temporary, ...settings.flatMap((setting) => ['-c', setting]), 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', remote, ...refspecs], { signal: this.signal, wholeTree: true });
    const from = join(temporary, 'objects/pack');
    const to = join(this.repo.commonDir, 'objects/pack');
    await mkdir(to, { recursive: true });
    // Git looks for the .idx, so that has to come last.
    const names = (await readdir(from).catch(() => [])).sort((a, b) => Number(a.endsWith('.idx')) - Number(b.endsWith('.idx')));
    for (const name of names) if (!(await isFile(join(to, name)))) await rename(join(from, name), join(to, name));
    return names.length > 0;
  }

  private async existing(oids: readonly string[]): Promise<Set<string>> {
    if (oids.length === 0) return new Set();
    const { stdout } = await this.repo.read(['cat-file', '--batch-check'], { stdin: oids.map((oid) => `${oid}\n`).join('') });
    return new Set(stdout.split('\n').flatMap((line) => /^([0-9a-f]{40,64}) (?:commit|tag) /.exec(line)?.[1] ?? []));
  }

  /** Points a branch at the newest version in its log that’s still there. */
  async fixRefs(refs: readonly string[]): Promise<boolean> {
    let changed = false;
    for (const ref of refs) {
      if (this.tried.has(ref) || ref.split('/').includes('..')) continue;
      this.tried.add(ref);
      const read = (path: string) => readFile(join(this.repo.commonDir, path), 'utf8').catch(() => '');
      const own = /^[0-9a-f]{40,64}(?=\s*$)/.exec(await read(ref))?.[0];
      const logged = (await read(`logs/${ref}`)).split('\n').flatMap((line) => /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) /.exec(line)?.[1] ?? []).reverse();
      const known = await this.existing([...(own ? [own] : []), ...logged]);
      // Fine again, now that its commit is back.
      if (own && known.has(own)) continue;
      const newest = logged.find((oid) => known.has(oid));
      const branch = ref.startsWith('refs/heads/') ? ref.slice(11) : null;
      // Without a log, it’s better to leave a branch as it is than to make it disappear.
      if (!newest && !ref.startsWith('refs/remotes/')) continue;
      await this.putAside(join(this.repo.commonDir, ref));
      if (newest) {
        await this.repo.run(['update-ref', '-m', 'gitplex: repair', ref, newest], { signal: this.signal });
        const subject = (await this.repo.find(newest))?.subject || '(no message)';
        this.say(`“${branch ?? ref.replace(/^refs\/(?:remotes\/|tags\/)?/, '')}” is back at “${subject}”${newest === logged[0] ? '' : ', its newest version that’s still complete'}.`);
      } else this.say(`Forgot “${ref.slice(13)}”. The next fetch gets it again.`);
      changed = true;
    }
    return changed;
  }

  /** Whether a damaged list of staged files got moved, now or in an earlier repair, and there’s no new one yet. */
  private async lacksIndex(): Promise<boolean> {
    const index = join(this.repo.gitDir, 'index');
    if (await isFile(index)) return false;
    const all = dirname(this.folder);
    for (const name of await readdir(all).catch(() => [])) if (await isFile(join(all, name, relative(this.repo.commonDir, index)))) return true;
    return false;
  }

  /** What was staged is in the files anyway, so the list can start over from the latest commit. */
  async fixIndex({ index, missing }: Damage): Promise<boolean> {
    const head = await this.repo.resolve('HEAD').catch(() => null);
    const fill = async () => (await this.repo.run(['read-tree', 'HEAD'], { okCodes: FAILS, signal: this.signal })).code === 0;
    if (index && !this.tried.has('index')) {
      this.tried.add('index');
      const moved = await this.putAside(join(this.repo.gitDir, 'index'));
      if (!moved) return false;
      // Without a complete latest version there’s nothing to start from.
      this.say(head === null || (await fill()) ? INDEX_MADE : INDEX_MOVED);
      return true;
    }
    if (!head) return false;
    // Git stops at a damaged list, so what else was missing only came back after that. Without a list, every
    // file would look deleted.
    if ((await this.lacksIndex()) && (await fill())) {
      const moved = this.fixed.indexOf(INDEX_MOVED);
      if (moved !== -1) this.fixed.splice(moved, 1);
      this.say(INDEX_MADE);
      return true;
    }
    const staged: string[] = [];
    for (const { start, path, oid } of missing) {
      // Without changes, the latest version needs the same part, so unstaging wouldn’t help.
      if (start === '' && path && !this.tried.has(`:${path}`) && (await this.repo.objectAt(`HEAD:${path}`)) !== oid) staged.push(path);
    }
    let changed = false;
    for (const path of new Set(staged)) {
      this.tried.add(`:${path}`);
      // `git reset` would look at the version that’s gone.
      const { stdout, code } = await this.repo.read(['ls-tree', '-z', '--full-tree', 'HEAD', '--', path], { okCodes: FAILS, env: { GIT_LITERAL_PATHSPECS: '1' } });
      // The latest version isn’t complete either, so there’s nothing to put there instead.
      if (code !== 0) continue;
      changed = true;
      await this.repo.run(['update-index', '-z', '--index-info'], { stdin: `0 ${head.replace(/./g, '0')}\t${path}\0${stdout}`, signal: this.signal });
      this.say(`Unstaged ${path}, because the version that was staged is gone. Your file stayed as it is.`);
    }
    return changed;
  }
}
