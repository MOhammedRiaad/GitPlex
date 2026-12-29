import { readFile } from 'node:fs/promises';
import { forkChoice, MAIN_NAMES } from '../../shared/fork';
import type { WebsiteInfo, WebTarget } from '../../shared/types';
import { type NoWebsite, type Page, pageUrl, readWebsite, type Website } from '../../shared/website';
import { mapLines, linesOf } from './spread';
import { patchArgs } from './patch';
import type { Repository } from './repository';
import { resolveContained } from './safePath';

/** Why there’s no page to open, with what to do about it. */
export class WebsiteError extends Error {
  constructor(
    message: string,
    readonly suggestion?: string,
    /** The setting for servers would help. */
    readonly settings = false,
  ) {
    super(message);
  }
}

type Known = Readonly<Record<string, string>>;

interface Branch {
  fullName: string;
  upstream: string;
  current: boolean;
}

/** What’s read from the repository for one question about its website. */
interface Facts {
  remotes: string[];
  locals: Branch[];
  /** Names like origin/main, and where the remote’s main branch points. */
  tracked: Set<string>;
  heads: Map<string, string>;
}

async function readFacts(repo: Repository): Promise<Facts> {
  const [remotes, refs] = await Promise.all([
    repo.read(['remote']),
    repo.read(['for-each-ref', '--format=%(refname)%00%(upstream)%00%(symref)%00%(HEAD)', 'refs/heads', 'refs/remotes']),
  ]);
  const facts: Facts = {
    // A name like that would be read as an option.
    remotes: remotes.stdout.split('\n').filter((name) => name && !name.startsWith('-')),
    locals: [],
    tracked: new Set(),
    heads: new Map(),
  };
  for (const line of refs.stdout.split('\n').filter(Boolean)) {
    const [fullName = '', upstream = '', symref = '', head = ''] = line.split('\0');
    if (fullName.startsWith('refs/heads/')) facts.locals.push({ fullName, upstream, current: head === '*' });
    else if (symref) {
      const name = symref.slice('refs/remotes/'.length);
      const remote = remoteOf(facts.remotes, name);
      if (remote && fullName === `refs/remotes/${remote}/HEAD`) facts.heads.set(remote, name.slice(remote.length + 1));
    } else facts.tracked.add(fullName.slice('refs/remotes/'.length));
  }
  return facts;
}

/** The remote that a branch like origin/topic/a belongs to. Remote names can have slashes too. */
function remoteOf(remotes: readonly string[], name: string): string | null {
  return remotes.filter((remote) => name.startsWith(`${remote}/`)).sort((a, b) => b.length - a.length)[0] ?? null;
}

/** The remote of the current branch comes first, then origin, then the others. */
function preferred(facts: Facts): string[] {
  const upstream = facts.locals.find((branch) => branch.current)?.upstream ?? '';
  const own = upstream.startsWith('refs/remotes/') ? remoteOf(facts.remotes, upstream.slice('refs/remotes/'.length)) : null;
  const rank = (remote: string) => (remote === own ? 0 : remote === 'origin' ? 1 : 2);
  return [...facts.remotes].sort((a, b) => rank(a) - rank(b));
}

/** The main branch of a remote, or null when that isn’t clear. */
function mainBranch(facts: Facts, remote: string): string | null {
  return facts.heads.get(remote) ?? MAIN_NAMES.find((name) => facts.tracked.has(`${remote}/${name}`)) ?? null;
}

/** Where a branch of your own is on a remote, or null when it wasn’t pushed. */
function published(facts: Facts, name: string): { remote: string; branch: string } | null {
  const local = facts.locals.find((candidate) => candidate.fullName === `refs/heads/${name}`);
  const upstream = local?.upstream.startsWith('refs/remotes/') ? local.upstream.slice('refs/remotes/'.length) : null;
  const usual = upstream ? remoteOf(facts.remotes, upstream) : null;
  const order = [...new Set([...(usual ? [usual] : []), ...preferred(facts)])];
  const same = order.find((remote) => facts.tracked.has(`${remote}/${name}`));
  if (same) return { remote: same, branch: name };
  // Pushed under another name. A new branch often follows the main one, which isn’t it.
  if (!upstream || !usual || !facts.tracked.has(upstream)) return null;
  const other = upstream.slice(usual.length + 1);
  return MAIN_NAMES.includes(other) || other === mainBranch(facts, usual) ? null : { remote: usual, branch: other };
}

/** Why a remote has no website, in words. */
function refusal(remote: string, why: NoWebsite): WebsiteError {
  switch (why.reason) {
    case 'local':
      return new WebsiteError(`“${remote}” is a folder, so it has no website.`);
    case 'unsupported':
      return new WebsiteError(`GitPlex only supports Bitbucket Cloud (bitbucket.org), not the Bitbucket server on “${why.host}”.`);
    case 'unknown':
      return why.short
        ? new WebsiteError(`“${why.host}” is a short name, probably from your SSH settings, so its website isn’t known.`, `Change the address of “${remote}” to the full name of the server.`)
        : new WebsiteError(`GitPlex doesn’t know what runs on “${why.host}”.`, 'Name it in the setting “gitplex.websites” as github, gitlab, bitbucket, azure or gitea.', true);
    default:
      return new WebsiteError(`GitPlex can’t tell which website belongs to “${remote}”.`);
  }
}

async function websiteOf(repo: Repository, remote: string, known: Known): Promise<Website | WebsiteError> {
  // Also applies the settings that rewrite addresses.
  const { stdout, code } = await repo.read(['remote', 'get-url', remote], { okCodes: [0, 2, 128] });
  if (code !== 0) return new WebsiteError(`“${remote}” has no address.`);
  const site = readWebsite(stdout.split('\n')[0]!.trim(), known);
  return 'reason' in site ? refusal(remote, site) : site;
}

/** The first of these remotes with a website, or why the first one has none. */
async function choose(repo: Repository, remotes: readonly string[], known: Known): Promise<{ remote: string; site: Website }> {
  let problem: WebsiteError | null = null;
  for (const remote of remotes) {
    const site = await websiteOf(repo, remote, known);
    if (!(site instanceof WebsiteError)) return { remote, site };
    problem ??= site;
  }
  throw problem ?? new WebsiteError('This project isn’t connected to a remote.', 'Connect to a remote first.');
}

/** The remotes that have a commit, as far as the last fetch knows. */
async function holders(repo: Repository, facts: Facts, commit: string): Promise<string[]> {
  const { stdout } = await repo.read(['for-each-ref', `--contains=${commit}`, '--format=%(refname)', 'refs/remotes']);
  const found = new Set(stdout.split('\n').map((name) => remoteOf(facts.remotes, name.slice('refs/remotes/'.length))));
  return preferred(facts).filter((remote) => found.has(remote));
}

async function withCommit(repo: Repository, facts: Facts, commit: string, known: Known): Promise<Website> {
  if (!(await repo.resolve(commit))) throw new WebsiteError('That commit doesn’t exist anymore.');
  if (facts.remotes.length === 0) return (await choose(repo, [], known)).site;
  const remotes = await holders(repo, facts, commit);
  if (remotes.length === 0) {
    throw new WebsiteError('This commit isn’t on a remote yet, as far as the last fetch knows.', 'Push it first, then try again.');
  }
  return (await choose(repo, remotes, known)).site;
}

async function pushed(repo: Repository, facts: Facts, ref: string, known: Known): Promise<{ remote: string; site: Website; branch: string }> {
  if (ref.startsWith('refs/remotes/')) {
    const name = ref.slice('refs/remotes/'.length);
    const remote = remoteOf(facts.remotes, name);
    if (!remote || !facts.tracked.has(name)) throw new WebsiteError(`“${name}” doesn’t exist anymore.`, 'Fetch to update the list.');
    return { ...(await choose(repo, [remote], known)), branch: name.slice(remote.length + 1) };
  }
  const name = ref.slice('refs/heads/'.length);
  const found = published(facts, name);
  if (!found) {
    if (facts.remotes.length === 0) await choose(repo, [], known);
    throw new WebsiteError(`“${name}” isn’t on a remote yet, as far as the last fetch knows.`, 'Push it first, then try again.');
  }
  return { ...(await choose(repo, [found.remote], known)), branch: found.branch };
}

async function pullRequest(repo: Repository, facts: Facts, ref: string, known: Known): Promise<{ site: Website; page: Page }> {
  const { remote, site, branch } = await pushed(repo, facts, ref, known);
  const main = mainBranch(facts, remote);
  if (branch === main || (main === null && MAIN_NAMES.includes(branch))) {
    throw new WebsiteError(`“${branch}” is the main branch, so there’s nothing to ask to be merged.`, 'Create a branch for your work first.');
  }
  // With a copy of your own, GitHub takes the request at the original, and names the copy by its owner.
  const fork = forkChoice({
    remotes: facts.remotes,
    refs: [...facts.tracked].map((name) => ({ kind: 'remote' as const, name, fullName: `refs/remotes/${name}`, oid: '' })),
    head: { branch, oid: '', upstream: null, ahead: 0, behind: 0, upstreamGone: false },
  });
  if (fork && fork.from !== remote && site.server === 'github') {
    const original = await websiteOf(repo, fork.from, known);
    if (!(original instanceof WebsiteError) && original.server === 'github' && original.home.toLowerCase() !== site.home.toLowerCase()) {
      return { site: original, page: { kind: 'pullRequest', branch, into: mainBranch(facts, fork.from), owner: site.project[0]! } };
    }
  }
  return { site, page: { kind: 'pullRequest', branch, into: main } };
}

/** The address of the page that `target` describes. Throws a WebsiteError when there’s none. */
export async function websiteLink(repo: Repository, target: WebTarget, known: Known): Promise<string> {
  const facts = await readFacts(repo);
  switch (target.kind) {
    case 'project': {
      const { site } = await choose(repo, preferred(facts), known);
      return pageUrl(site, { kind: 'project' });
    }
    case 'commit':
      return pageUrl(await withCommit(repo, facts, target.commit, known), target);
    case 'file': {
      const site = await withCommit(repo, facts, target.commit, known);
      if (!(await repo.blobExists(target.commit, target.path))) {
        throw new WebsiteError(`“${target.path}” isn’t a file in that version.`);
      }
      const lines = target.from && target.to ? { from: target.from, to: target.to } : undefined;
      return pageUrl(site, { kind: 'file', commit: target.commit, path: target.path, lines });
    }
    case 'branch': {
      const { site, branch } = await pushed(repo, facts, target.ref, known);
      return pageUrl(site, { kind: 'branch', branch });
    }
    case 'pullRequest': {
      const { site, page } = await pullRequest(repo, facts, target.ref, known);
      return pageUrl(site, page);
    }
  }
}

/** What the views show: the server’s name, and whether to offer a pull request for the current branch. */
export async function websiteInfo(repo: Repository, known: Known): Promise<WebsiteInfo> {
  const facts = await readFacts(repo);
  let name: string | null = null;
  let available = false;
  for (const remote of preferred(facts)) {
    const site = await websiteOf(repo, remote, known);
    if (!(site instanceof WebsiteError)) {
      [name, available] = [site.name, true];
      break;
    }
    // For an unknown server, the button says how to name it.
    available ||= site.settings;
  }
  const current = facts.locals.find((branch) => branch.current);
  let request: string | null = null;
  if (current && name) {
    try {
      const { site } = await pullRequest(repo, facts, current.fullName, known);
      request = site.server === 'gitlab' ? 'merge request' : 'pull request';
    } catch (error) {
      if (!(error instanceof WebsiteError)) throw error;
    }
  }
  return { available, name, request };
}

/**
 * A file in the commit that’s checked out, with the lines that correspond to `lines` in the file on disk.
 * Fails for lines that aren’t committed.
 */
export async function committedFile(repo: Repository, path: string, lines?: { from: number; to: number }): Promise<WebTarget> {
  const commit = await repo.resolve('HEAD');
  if (!commit) throw new WebsiteError('There’s nothing on a website yet.', 'Make your first commit, then push it.');
  const env = { GIT_LITERAL_PATHSPECS: '1' };
  let committed = path;
  if (!(await repo.blobExists(commit, path))) {
    // Renamed and staged, it’s still under its old name in the commit.
    const { stdout } = await repo.read(['diff-index', '--cached', '-M', '-z', '--name-status', commit, '--']);
    const fields = stdout.split('\0');
    for (let index = 0; index + 1 < fields.length; index++) {
      const status = fields[index++]!;
      if (status.startsWith('R') && fields[index + 1] === path) committed = fields[index]!;
      if (status.startsWith('R') || status.startsWith('C')) index++;
    }
    if (committed === path) throw new WebsiteError(`“${path}” isn’t committed yet.`, 'Commit it and push, then try again.');
  }
  const file = { kind: 'file' as const, commit, path: committed };
  if (!lines) return file;
  const { stdout: diff } = await repo.read([...patchArgs('diff'), '-M', '--unified=0', commit, '--', ...new Set([committed, path])], { env });
  // Nothing has lines there, such as a picture.
  if (/^Binary files /m.test(diff)) return file;
  const onDisk = await resolveContained(repo.root, path, { noFollowLeaf: true });
  // A link to somewhere else has no lines of its own.
  if (!onDisk.inside) return file;
  const count = linesOf(await readFile(onDisk.path, 'utf8')).length;
  if (count === 0) return file;
  // The cursor can be after the last line.
  const first = Math.min(lines.from, count);
  const wanted = mapLines(diff, count).slice(first, Math.min(lines.to, count) + 1);
  if (wanted.every((line) => line === 0)) throw new WebsiteError('These lines aren’t committed yet.', 'Commit them and push, then try again.');
  if (wanted.includes(0)) throw new WebsiteError('Some of these lines aren’t committed yet.', 'Commit them and push, or choose only committed lines.');
  return { ...file, from: wanted[0]!, to: wanted.at(-1)! };
}
