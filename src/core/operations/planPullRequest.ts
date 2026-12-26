import type { OperationRequest, Remote, RepoState } from '../../shared/types';
import { branchNameConflict } from '../../shared/branchName';
import { findRef, type PlanContext } from './context';
import { accept, carriesChanges, defaultRemote, localNames, NO_REMOTE, orphanNotice, type Planned, refuse, step, UNDO_YES } from './planning';
import { openElsewhere } from './planWorktrees';

/**
 * Where servers keep pull requests for Git to fetch. GitHub, Gitea and Forgejo do it the same way. Azure
 * only has the result of merging them.
 */
const SERVERS = {
  github: (number: string) => `refs/pull/${number}/head`,
  gitlab: (number: string) => `refs/merge-requests/${number}/head`,
  bitbucket: (number: string) => `refs/pull-requests/${number}/from`,
  azure: (number: string) => `refs/pull/${number}/merge`,
};
type Server = keyof typeof SERVERS;

/** What somebody typed or pasted. The server is null when that only says the number. */
export interface Named {
  number: string;
  server: Server | null;
  /** The project in a link. */
  link: { host: string; project: string } | null;
}

const LINKS: readonly [RegExp, Server][] = [
  [/^\/(.+?)\/pulls?\/(\d+)(?:\/|$)/, 'github'],
  [/^\/(.+?)\/(?:-\/)?merge_requests\/(\d+)(?:\/|$)/, 'gitlab'],
  [/^\/(.+?)\/pull-requests\/(\d+)(?:\/|$)/, 'bitbucket'],
  [/^\/(.+?)\/pullrequest\/(\d+)(?:\/|$)/, 'azure'],
];

export function readNamed(text: string): Named | null {
  const typed = /^([#!]?)0*([1-9]\d{0,9})$/.exec(text.trim());
  if (typed) return { number: typed[2]!, server: typed[1] === '!' ? 'gitlab' : null, link: null };
  const url = toUrl(text.trim());
  if (!url) return null;
  for (const [pattern, server] of LINKS) {
    const match = pattern.exec(url.pathname);
    if (match && /[1-9]/.test(match[2]!)) {
      return { number: match[2]!.replace(/^0+/, ''), server, link: { host: url.hostname, project: projectPath(match[1]!) } };
    }
  }
  return null;
}

function toUrl(text: string): URL | null {
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** The host and project in the address of a remote, in any of the ways to write one. */
export function readAddress(address: string): { host: string; project: string } | null {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
    try {
      const { hostname, pathname } = new URL(address);
      return hostname ? { host: hostname, project: projectPath(pathname) } : null;
    } catch {
      return null;
    }
  }
  const short = /^(?:[^@/\\]+@)?([^:/\\]{2,}):(?!\/\/)(.+)$/.exec(address);
  return short ? { host: short[1]!, project: projectPath(short[2]!) } : null;
}

/** The same project has different paths in links and in addresses, depending on the server. */
function projectPath(path: string): string {
  let text = path;
  try {
    text = decodeURIComponent(path);
  } catch {
    // Not encoded, so it’s fine as it is.
  }
  return text
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')
    .replace(/^(?:projects|users)\/([^/]+)\/repos\//, (match, owner: string) => (match.startsWith('users') ? `~${owner}/` : `${owner}/`))
    .replace(/^(?:scm|v3)\//, '')
    .replace(/(^|\/)_git\//, '$1');
}

/** Names without a dot are short names that somebody chose for SSH, so they can mean any server. */
function sameHost(left: string, right: string): boolean {
  const [a, b] = [left.toLowerCase(), right.toLowerCase()];
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`) || !a.includes('.') || !b.includes('.');
}

function serverOf(host: string | undefined): Server | null {
  if (!host) return null;
  if (/(^|\.)(dev\.azure\.com|visualstudio\.com)$/i.test(host)) return 'azure';
  if (/gitlab/i.test(host)) return 'gitlab';
  return /bitbucket/i.test(host) ? 'bitbucket' : null;
}

function findRemote(named: Named, chosen: string | undefined, remotes: readonly Remote[], state: RepoState): Remote | null {
  const { link } = named;
  if (link) {
    const matching = remotes.filter(({ url }) => {
      const address = readAddress(url);
      return address !== null && address.project === link.project && sameHost(address.host, link.host);
    });
    return matching.find(({ name }) => name === chosen) ?? matching[0] ?? null;
  }
  // For someone with a copy of their own, pull requests are at the original.
  const name = chosen ?? (state.remotes.includes('upstream') ? 'upstream' : defaultRemote(state));
  return remotes.find((remote) => remote.name === name) ?? null;
}

/** Gets the commits of a pull request, on a branch of its own. */
export function planGetPullRequest(
  request: Extract<OperationRequest, { type: 'getPullRequest' }>,
  { state, remotes, orphans }: PlanContext,
): Planned {
  if (state.remotes.length === 0) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  if (!state.head.oid) return refuse('This project has no commits yet.', 'Pull first.');
  const text = request.which.trim();
  if (!text) return refuse('Enter the number of the pull request, or paste its link.');
  const named = readNamed(text);
  if (!named) return refuse('That isn’t a number or a link to a pull request.', 'A link looks like https://github.com/someone/project/pull/12.');
  const { number, link } = named;
  const remote = findRemote(named, request.remote, remotes, state);
  if (!remote) {
    return link
      ? refuse(`That pull request belongs to “${link.project}”, and this project isn’t connected to it.`, 'Connect to it under Project setup first.')
      : refuse(`There’s no remote named “${request.remote ?? ''}”.`);
  }
  if (remote.name.startsWith('-')) return refuse(`The remote name “${remote.name}” starts with a dash, so Git UI won’t fetch from it.`);
  const host = link?.host ?? readAddress(remote.url)?.host;
  if (host && /(^|\.)bitbucket\.org$/i.test(host)) {
    return refuse('Bitbucket Cloud doesn’t let Git fetch pull requests by number.', 'Fetch, then choose the branch that the pull request names.');
  }
  const server = named.server ?? serverOf(host) ?? 'github';
  // GitLab has its own word for them.
  const what = `${server === 'gitlab' ? 'merge' : 'pull'} request ${number}`;
  const branch = `${server === 'gitlab' ? 'mr' : 'pr'}-${number}`;
  const source = SERVERS[server](number);
  const exists = findRef(state, 'local', branch) !== null;
  const care = 'Someone else wrote this. Look at it before you run it.';
  const shared = {
    warnings: [care, ...(server === 'azure' ? ['Azure only offers what the project looks like after merging it.'] : [])],
    undo: UNDO_YES,
    label: `Get ${what}`,
    state,
  };
  if (exists && state.head.branch === branch) {
    return accept({
      ...shared,
      title: `Update ${what}`,
      summary: `Gets the newest commits of ${what} from “${remote.name}”. You’re on its branch already.`,
      steps: [step(['pull', '--ff-only', '--no-tags', remote.name, source], 'Downloads new commits, and adds them only if you have none of your own.')],
      risk: 'safe',
      confirmLabel: 'Update',
      doneMessage: `“${branch}” has everything from ${what}.`,
    });
  }
  const elsewhere = openElsewhere(state, branch);
  if (elsewhere) return refuse(`“${branch}” is open in the folder “${elsewhere.name}”.`, 'Open that folder, and get it there.');
  const conflict = exists ? null : branchNameConflict(branch, localNames(state));
  if (conflict) return refuse(conflict);
  const notice = orphanNotice(orphans, 'safe');
  return accept({
    ...shared,
    title: exists ? `Update ${what}` : `Get ${what}`,
    summary: `${exists ? `Brings your branch “${branch}” up to date with ${what} on “${remote.name}”` : `Downloads ${what} from “${remote.name}” to a new branch named “${branch}”`}, and switches to it, so that you can try it.${carriesChanges(state)}`,
    steps: [
      step(
        ['fetch', '--no-tags', remote.name, `${source}:refs/heads/${branch}`],
        exists ? 'Downloads new commits, and moves the branch only if it has none of its own.' : 'Downloads the commits and creates the branch.',
      ),
      step(['switch', '--no-overwrite-ignore', branch], 'Updates your files, and stops if that would replace a file Git ignores.'),
    ],
    ...notice,
    warnings: [...shared.warnings, ...notice.warnings],
    confirmLabel: exists ? 'Update and switch' : 'Get and switch',
    doneMessage: `Switched to ${branch}, which has ${what}.`,
  });
}
