import { createHash } from 'node:crypto';
import type { CommitSummary, FileChange, Ref, RepoState } from '../../shared/types';
import { readPatch } from './filePatch';
import { findMain } from './finishedBranches';
import { parseRawDiff } from './parsers';
import { type FilePatch, patchArgs, toText } from './patch';
import { quotePath, readObjects, rebuildCommands, splitObject, WORKPLACE } from './pastFile';
import type { Repository } from './repository';
import { mapLimit } from './safePath';

/**
 * Puts each staged change into the commit that last changed the same lines. Git’s own way is a rebase, which
 * stops at conflicts as soon as lines of different commits are next to each other. This looks up where the
 * lines were in every commit since then, and builds those commits again with the change in the right place.
 * What doesn’t fit exactly stays staged. No file on disk changes.
 */

const MAX_COMMITS = 100;
const MAX_FILES = 100;

/** A run of lines that others replace. Line numbers count from 1. */
export interface Block {
  /** The first line that goes, or the one that the new lines go in front of. */
  at: number;
  removed: string[];
  added: string[];
}

export interface SpreadGroup {
  commit: CommitSummary;
  files: { path: string; blocks: Block[] }[];
}

export interface SpreadRebuild {
  /** Oldest first. The contents have one character per byte. */
  commits: { oid: string; files: { path: string; mode: string; content: string }[] }[];
}

export interface SpreadFacts {
  /** How many commits the changes could go into. */
  candidates: number;
  /** Newest first. */
  groups: SpreadGroup[];
  /** Files with staged changes that stay as they are. */
  left: string[];
  rebuild: SpreadRebuild;
  /** Whether a remote branch has any of the commits that get built again. */
  published: boolean;
  id: string;
}

export const linesOf = (content: string): string[] => content.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** The changes of a file, each without the lines around it. */
export function readBlocks({ hunks }: Pick<FilePatch, 'hunks'>): Block[] {
  const blocks: Block[] = [];
  for (const { oldStart, lines } of hunks) {
    // Git gives a side without lines the number of the line before it.
    let next = lines.some(({ mark }) => mark !== '+') ? oldStart : oldStart + 1;
    let block: Block | null = null;
    for (const { mark, text, noNewline } of lines) {
      if (mark === ' ') {
        block = null;
        next++;
        continue;
      }
      if (!block) blocks.push((block = { at: next, removed: [], added: [] }));
      (mark === '-' ? block.removed : block.added).push(noNewline ? text : `${text}\n`);
      if (mark === '-') next++;
    }
  }
  return blocks;
}

/**
 * Where each line of the new version is in the old one, or 0. Reads a diff between the two without lines around
 * the changes. Both count from 1.
 */
export function mapLines(diff: string, count: number): number[] {
  const map = new Array<number>(count + 1).fill(0);
  let [next, shift] = [1, 0];
  const same = (end: number) => {
    for (; next < end && next <= count; next++) map[next] = next - shift;
  };
  for (const match of diff.matchAll(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [before, start, now] = [Number(match[1] ?? 1), Number(match[2]), Number(match[3] ?? 1)];
    const first = now === 0 ? start + 1 : start;
    same(first);
    next = first + now;
    shift += now - before;
  }
  same(count + 1);
  return map;
}

/** Where a change goes in another version, or null when it doesn’t fit there exactly. */
export function placeIn(block: Block, map: readonly number[], count: number): number | null {
  const { at, removed, added } = block;
  let place: number;
  if (removed.length > 0) {
    place = map[at] ?? 0;
    if (place === 0 || removed.some((_, index) => map[at + index] !== place + index)) return null;
  } else {
    const [before, after] = [map[at - 1] ?? 0, map[at] ?? 0];
    if (at > 1 ? before === 0 : after === 0) return null;
    place = at > 1 ? before + 1 : after;
  }
  // A line without a line break can only be the last one.
  const last = added.at(-1);
  return last !== undefined && !last.endsWith('\n') && place + removed.length - 1 !== count ? null : place;
}

export function applyBlocks(lines: readonly string[], placed: readonly { place: number; block: Block }[]): string {
  const result = [...lines];
  // From the end, so that the places of the others stay right.
  for (const { place, block } of [...placed].sort((a, b) => b.place - a.place || b.block.at - a.block.at)) {
    result.splice(place - 1, block.removed.length, ...block.added);
  }
  return result.join('');
}

/** The newest commits in one line, which changes can go into. Never behind a merge, or before what was downloaded. */
async function readCandidates(repo: Repository, state: RepoState, head: string, pushed: boolean): Promise<CommitSummary[]> {
  const [{ items }, cutOff] = await Promise.all([repo.commits(['--first-parent', head], MAX_COMMITS), repo.cutOff()]);
  const end = items.findIndex(({ oid, parents }) => parents.length > 1 || cutOff.has(oid));
  const line = end === -1 ? items : items.slice(0, end);
  const others = pushed ? await mainTips(repo, state.refs, state.head.branch) : ['--remotes'];
  if (others.length === 0) return line;
  const { stdout } = await repo.read(['rev-list', '--first-parent', `--max-count=${MAX_COMMITS}`, head, '--not', ...others, '--']);
  const own = new Set(stdout.split('\n'));
  const stop = line.findIndex(({ oid }) => !own.has(oid));
  return stop === -1 ? line : line.slice(0, stop);
}

/** On a branch for some work, the commits of the main branch belong to everyone. */
async function mainTips(repo: Repository, refs: readonly Ref[], branch: string | null): Promise<string[]> {
  const main = await findMain(repo, refs, branch);
  return main.name === branch ? [] : main.tips;
}

/** For each line, the commit that last changed it. */
async function readOwners(repo: Repository, path: string, head: string, oldest: CommitSummary): Promise<string[]> {
  const range = oldest.parents[0] ? `${oldest.parents[0]}..${head}` : head;
  const { stdout } = await repo.read(['blame', '--porcelain', '--ignore-revs-file=', range, '--', path], { env: { GIT_LITERAL_PATHSPECS: '1' } });
  const owners: string[] = [];
  for (const match of stdout.matchAll(/^([0-9a-f]{40,64}) \d+ (\d+)(?: \d+)?$/gm)) owners[Number(match[2])] = match[1]!;
  return owners;
}

interface Version {
  mode: string;
  oid: string;
}

/** What each of these files was in each commit, newest first, or null where it didn’t exist. */
async function readVersions(repo: Repository, commits: readonly CommitSummary[], paths: readonly string[]): Promise<Map<string, (Version | null)[]>> {
  const env = { GIT_LITERAL_PATHSPECS: '1' };
  const [tree, changes] = await Promise.all([
    repo.read(['ls-tree', '-r', '-z', '--full-tree', commits[0]!.oid, '--', ...paths], { env }),
    repo.read(['diff-tree', '--stdin', '-r', '-z', '--root', '--raw', '--no-renames', '--no-abbrev', '--', ...paths], {
      env,
      stdin: commits.map(({ oid }) => `${oid}\n`).join(''),
    }),
  ]);
  const now = new Map<string, Version | null>();
  for (const entry of tree.stdout.split('\0').filter(Boolean)) {
    const [, mode, oid, path] = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(entry)!;
    now.set(path!, { mode: mode!, oid: oid! });
  }
  // What each commit had before it changed the file is what the one before it has.
  const before = new Map<string, Map<string, Version | null>>();
  let current = new Map<string, Version | null>();
  const fields = changes.stdout.split('\0');
  const known = new Set(commits.map(({ oid }) => oid));
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (known.has(field)) before.set(field, (current = new Map()));
    else if (field.startsWith(':')) {
      const [mode = '', , oid = ''] = field.slice(1).split(' ');
      current.set(fields[++i]!, /^0+$/.test(mode) ? null : { mode, oid });
    }
  }
  return new Map(
    paths.map((path) => {
      let version = now.get(path) ?? null;
      return [
        path,
        commits.map(({ oid }) => {
          const own = version;
          const earlier = before.get(oid);
          if (earlier?.has(path)) version = earlier.get(path)!;
          return own;
        }),
      ];
    }),
  );
}

/** One change, the position of its commit among the candidates, and its place in that commit and every newer one. */
interface Assigned {
  block: Block;
  to: number;
  places: number[];
}

export function chooseCommit({ at, removed }: Block, owners: readonly (string | undefined)[], rank: ReadonlyMap<string, number>): number | null {
  const all = removed.length > 0 ? removed.map((_, index) => owners[at + index]) : [owners[at - 1], owners[at]].filter((owner) => owner !== undefined);
  const known = all.flatMap((owner) => (owner !== undefined && rank.has(owner) ? [rank.get(owner)!] : []));
  // New lines next to old ones can be about anything, so only add them where everything around them is.
  if (known.length === 0 || (removed.length === 0 && known.length < all.length)) return null;
  return Math.min(...known);
}

/**
 * Git shows changed lines next to each other as one change, even when different commits wrote them. As long as
 * it’s clear which new line replaces which old one, each can go to its own commit.
 */
export function splitByOwner(block: Block, owners: readonly (string | undefined)[]): Block[] {
  const { at, removed, added } = block;
  if (removed.length < 2 || (added.length > 0 && added.length !== removed.length)) return [block];
  const parts: Block[] = [];
  for (const [index, line] of removed.entries()) {
    if (index === 0 || owners[at + index] !== owners[at + index - 1]) parts.push({ at: at + index, removed: [], added: [] });
    const part = parts.at(-1)!;
    part.removed.push(line);
    if (added.length > 0) part.added.push(added[index]!);
  }
  return parts;
}

export async function readSpread(repo: Repository, state: RepoState, { pushed }: { pushed: boolean }): Promise<SpreadFacts> {
  const head = state.head.oid!;
  const commits = await readCandidates(repo, state, head, pushed);
  const everything = [...new Set(state.staged.map(({ path }) => path))];
  const nothing: SpreadFacts = { candidates: commits.length, groups: [], left: everything, rebuild: { commits: [] }, published: false, id: '' };
  // Only lines have somebody who wrote them last. New, deleted and renamed files stay staged.
  const files = state.staged.filter((file) => file.kind === 'modified' && !file.submodule && !/[\r\n]/.test(file.path)).slice(0, MAX_FILES);
  if (commits.length === 0 || files.length === 0) return nothing;
  const rank = new Map(commits.map(({ oid }, index) => [oid, index]));
  const versions = await readVersions(repo, commits, files.map(({ path }) => path));
  const found = await mapLimit(files, 4, (file) => assign(repo, file, head, commits, rank, versions.get(file.path)!));

  const complete = new Set(found.flatMap((file) => (file?.complete ? [file.path] : [])));
  const useful = found.filter((file) => file !== null && file.assigned.length > 0).map((file) => file!);
  if (useful.length === 0) return nothing;
  const oldest = Math.max(...useful.flatMap(({ assigned }) => assigned.map(({ to }) => to)));
  const rebuilt = commits.slice(0, oldest + 1).map(({ oid }, index) => ({
    oid,
    files: useful.flatMap(({ path, assigned, contents }) => {
      const placed = assigned.filter(({ to }) => to >= index).map(({ block, places }) => ({ block, place: places[index]! }));
      return placed.length === 0 ? [] : [{ path, mode: contents[index]!.mode, content: applyBlocks(contents[index]!.lines, placed) }];
    }),
  }));
  const groups = commits.flatMap((commit, index): SpreadGroup[] => {
    const own = useful.flatMap(({ path, assigned }) => {
      const blocks = assigned.filter(({ to }) => to === index).map(({ block }) => block);
      return blocks.length > 0 ? [{ path, blocks }] : [];
    });
    return own.length > 0 ? [{ commit, files: own }] : [];
  });
  const id = createHash('sha256').update(JSON.stringify(rebuilt)).digest('hex').slice(0, 16);
  return {
    candidates: commits.length,
    groups,
    left: everything.filter((path) => !complete.has(path)),
    rebuild: { commits: rebuilt.reverse() },
    published: await repo.isPublished(commits[oldest]!.oid),
    id,
  };
}

interface FileParts {
  path: string;
  /** Whether every change in it has a commit to go to. */
  complete: boolean;
  assigned: Assigned[];
  /** The file in each candidate, as far back as needed. */
  contents: { mode: string; lines: string[] }[];
}

async function assign(
  repo: Repository,
  file: FileChange,
  head: string,
  commits: readonly CommitSummary[],
  rank: ReadonlyMap<string, number>,
  versions: readonly (Version | null)[],
): Promise<FileParts | null> {
  const [result, owners] = await Promise.all([
    readPatch(repo, file, 'staged'),
    readOwners(repo, file.path, head, commits.at(-1)!).catch(() => [] as string[]),
  ]);
  if (!result.ok) return null;
  const blocks = readBlocks(result.patch).flatMap((block) => splitByOwner(block, owners));
  const wanted = blocks.flatMap((block) => {
    const to = chooseCommit(block, owners, rank);
    return to === null ? [] : [{ block, to }];
  });
  if (wanted.length === 0) return null;

  const needed: Version[] = [];
  for (const version of versions.slice(0, Math.max(...wanted.map(({ to }) => to)) + 1)) {
    if (!version || !version.mode.startsWith('100')) break;
    needed.push(version);
  }
  if (needed.length === 0) return null;
  const oids = [...new Set(needed.map(({ oid }) => oid))];
  const [blobs, maps] = [await readObjects(repo, 'blob', oids), new Map<string, number[]>()];
  const lines = new Map([...blobs].map(([oid, content]) => [oid, linesOf(content)]));
  const now = needed[0]!.oid;
  const count = lines.get(now)!.length;
  await mapLimit(oids, 4, async (oid) => {
    const diff = oid === now ? '' : (await repo.readBuffer([...patchArgs('diff'), '--unified=0', oid, now, '--'])).toString('latin1');
    maps.set(oid, mapLines(diff, count));
  });
  const assigned = wanted.flatMap(({ block, to }): Assigned[] => {
    if (to >= needed.length) return [];
    const places = needed.slice(0, to + 1).map(({ oid }) => placeIn(block, maps.get(oid)!, lines.get(oid)!.length));
    return places.every((place) => place !== null) ? [{ block, to, places }] : [];
  });
  // A mode that changed isn’t about any line, so the file stays staged for that.
  const complete = assigned.length === blocks.length && !(await changesMode(repo, file.path));
  return { path: file.path, complete, assigned, contents: needed.map(({ oid, mode }) => ({ mode, lines: lines.get(oid)! })) };
}

async function changesMode(repo: Repository, path: string): Promise<boolean> {
  const { stdout } = await repo.read(['diff-index', '--cached', '-z', '--no-renames', '--no-abbrev', 'HEAD', '--', path], { env: { GIT_LITERAL_PATHSPECS: '1' } });
  return parseRawDiff(stdout).some(({ mode, oldMode }) => mode !== oldMode);
}

/** The lines of a change, for people to read. */
export function showBlock({ removed, added }: Block): string[] {
  const show = (mark: string) => (line: string) => toText(`${mark}${line.replace(/\r?\n$/, '')}`);
  return [...removed.map(show('-')), ...added.map(show('+'))];
}

export const spreadCommands = (repo: Parameters<typeof rebuildCommands>[0]) => ({
  build: rebuildCommands(repo).build,
  move: ['update-ref', '-m', 'gitplex: spread changes over older commits', '--stdin', '-z'],
});

/** Builds the commits again and moves the branch over, together with those in `refs`. What’s staged stays staged. */
export async function spreadChanges(repo: Repository, { commits }: SpreadRebuild, refs: readonly { fullName: string; oid: string }[], signal?: AbortSignal): Promise<void> {
  const commands = spreadCommands(repo);
  try {
    const raw = await readObjects(repo, 'commit', commits.map(({ oid }) => oid), signal);
    const out: string[] = [];
    for (const [index, { oid, files }] of commits.entries()) {
      const { header, message } = splitObject(raw.get(oid)!);
      const [author, committer, encoding] = ['author', 'committer', 'encoding'].map((name) => header.find((line) => line.startsWith(`${name} `)));
      const parent = index > 0 ? `:${index}` : header.find((line) => line.startsWith('parent '))?.slice('parent '.length);
      out.push(
        ...(parent ? [] : [`reset ${WORKPLACE}\n`]),
        `commit ${WORKPLACE}\nmark :${index + 1}\n${author}\n${committer}\n${encoding ? `${encoding}\n` : ''}data ${message.length}\n${message}\n`,
        ...(parent ? [`from ${parent}\n`] : []),
        `M 040000 ${header[0]!.slice('tree '.length)} ""\n`,
        ...files.map(({ path, mode, content }) => `M ${mode} inline ${quotePath(path)}\ndata ${content.length}\n${content}\n`),
        '\n',
      );
    }
    out.push(...commits.map((_, index) => `get-mark :${index + 1}\n`), 'done\n');
    const { stdout } = await repo.run([...commands.build, '--done'], { stdin: Buffer.from(out.join(''), 'latin1'), signal });
    const built = stdout.split('\n').filter(Boolean);
    if (built.length !== commits.length) throw new Error('Git didn’t finish building the commits, so nothing changed.');
    const moved = new Map(commits.map(({ oid }, index) => [oid, built[index]!]));
    const updates = [{ fullName: 'HEAD', oid: commits.at(-1)!.oid }, ...refs].map(({ fullName, oid }) => `update ${fullName}\0${moved.get(oid)!}\0${oid}\0`);
    await repo.run(commands.move, { stdin: updates.join('') });
  } finally {
    await repo.run(['update-ref', '-d', WORKPLACE]).catch(() => undefined);
  }
}
