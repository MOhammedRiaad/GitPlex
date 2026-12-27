/** Where the server behind a remote’s address shows the project, a branch, a commit and more. Pure. */

export const SERVERS = ['github', 'gitlab', 'bitbucket', 'azure', 'gitea'] as const;
export type Server = (typeof SERVERS)[number];

/** The parts of the address of a remote, in any of the ways to write one. The path is as written. */
export interface Address {
  /** Such as https or ssh. Null for the short form, host:path. */
  scheme: string | null;
  host: string;
  /** Only when it isn’t the usual one of the scheme. */
  port: string;
  path: string;
}

/** Null for a folder on this computer, and for anything that isn’t an address. */
export function splitAddress(address: string): Address | null {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
    try {
      const { protocol, hostname, port, pathname } = new URL(address);
      return hostname ? { scheme: protocol.slice(0, -1).toLowerCase(), host: hostname, port, path: pathname } : null;
    } catch {
      return null;
    }
  }
  const short = /^(?:[^@/\\]+@)?([^:/\\]{2,}):(?!\/\/)(.+)$/.exec(address);
  return short ? { scheme: null, host: short[1]!, port: '', path: short[2]! } : null;
}

/** What runs on a host, as far as its name tells. */
export function serverOf(host: string | undefined): Server | null {
  if (!host) return null;
  if (/(^|\.)(dev\.azure\.com|visualstudio\.com)$/i.test(host)) return 'azure';
  if (/gitlab/i.test(host)) return 'gitlab';
  if (/bitbucket/i.test(host)) return 'bitbucket';
  if (/github/i.test(host)) return 'github';
  return /gitea|forgejo|codeberg/i.test(host) ? 'gitea' : null;
}

export interface Website {
  server: Server;
  /** What people call it, such as GitHub. */
  name: string;
  /** The page of the project. It’s https, unless the server only answers http on a port of its own. */
  home: string;
  /** The parts of the project’s path, not encoded. */
  project: string[];
}

export type NoWebsite =
  /** A folder, on this computer or on a shared drive. */
  | { reason: 'local' }
  | { reason: 'unreadable' }
  /** `short` names, such as from SSH settings, can mean any server. */
  | { reason: 'unknown'; host: string; short: boolean }
  /** Bitbucket Server has other links than Bitbucket Cloud. */
  | { reason: 'unsupported'; host: string };

/** Servers that also answer SSH on the port for web pages, under another name. */
const ALIASES: Record<string, string> = {
  'ssh.github.com': 'github.com',
  'altssh.gitlab.com': 'gitlab.com',
  'altssh.bitbucket.org': 'bitbucket.org',
};

const NAMES: Record<Server, string> = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', azure: 'Azure DevOps', gitea: 'Gitea' };

const SCHEMES = new Set(['http', 'https', 'ssh', 'git', 'git+ssh', 'ssh+git']);

/** `known` is the setting that says what runs on hosts whose name doesn’t. */
export function readWebsite(address: string, known: Readonly<Record<string, string>> = {}): Website | NoWebsite {
  // A helper that Git runs, written as name::address.
  if (/^[a-z][a-z0-9+.-]*::/i.test(address)) return { reason: 'unreadable' };
  const split = splitAddress(address);
  if (!split) return { reason: /^(?!file:)[a-z][a-z0-9+.-]*:\/\//i.test(address) ? 'unreadable' : 'local' };
  if (split.scheme !== null && !SCHEMES.has(split.scheme)) return { reason: split.scheme === 'file' ? 'local' : 'unreadable' };
  let host: string;
  try {
    // Also turns other alphabets into the form that browsers use.
    host = new URL(`https://${split.host}`).hostname.toLowerCase();
  } catch {
    return { reason: 'unreadable' };
  }
  host = Object.hasOwn(ALIASES, host) ? ALIASES[host]! : host;
  const web = split.scheme === 'http' || split.scheme === 'https';
  let segments = split.path.split('/').filter(Boolean);
  if (split.scheme !== null) segments = segments.map(decode);

  const setting = Object.entries(known).find(([name]) => name.toLowerCase() === host)?.[1];
  const server = SERVERS.find((candidate) => candidate === setting) ?? serverOf(host);
  if (!server || !host.includes('.')) return { reason: 'unknown', host, short: !host.includes('.') };
  if (server === 'bitbucket' && host !== 'bitbucket.org') return { reason: 'unsupported', host };

  if (server === 'azure') ({ host, segments } = azurePath(host, segments));
  else {
    const last = segments.length - 1;
    if (last >= 0) segments[last] = segments[last]!.replace(/\.git$/i, '');
  }
  if (segments.length < (server === 'azure' ? 3 : 2) || segments.some((part) => part === '' || part === '.' || part === '..')) {
    return { reason: 'unreadable' };
  }
  // Only the port of the web server belongs in a link.
  const port = web && split.port ? `:${split.port}` : '';
  // A port that speaks http doesn’t speak https too.
  const scheme = split.scheme === 'http' && port ? 'http' : 'https';
  const name = /(^|\.)codeberg\.org$/.test(host) ? 'Codeberg' : /forgejo/.test(host) && server === 'gitea' ? 'Forgejo' : NAMES[server];
  return { server, name, home: `${scheme}://${host}${port}/${segments.map(encodeURIComponent).join('/')}`, project: segments };
}

/** Azure writes the same project in several ways, and only one of them is a page. */
function azurePath(host: string, segments: string[]): { host: string; segments: string[] } {
  if (segments[0] === 'v3' && segments.length === 4) {
    const [, organization, project, repository] = segments as [string, string, string, string];
    if (host === 'ssh.dev.azure.com') return { host: 'dev.azure.com', segments: [organization, project, '_git', repository] };
    if (host === 'vs-ssh.visualstudio.com') return { host: `${organization}.visualstudio.com`, segments: [project, '_git', repository] };
  }
  // Azure DevOps Server writes _ssh where the page has _git.
  const parts = segments.map((part) => (part === '_ssh' ? '_git' : part));
  if (!parts.includes('_git') && parts.length > 1) parts.splice(-1, 0, '_git');
  return { host, segments: parts };
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    // Not encoded, so it’s fine as it is.
    return part;
  }
}

/** A branch, a tag or a commit, by its short name. */
export interface Version {
  kind: 'branch' | 'tag' | 'commit';
  name: string;
}

export type Page =
  | { kind: 'project' }
  | { kind: 'branch'; branch: string }
  | { kind: 'commit'; commit: string }
  | { kind: 'file'; commit: string; path: string; lines?: { from: number; to: number } | undefined }
  | { kind: 'compare'; from: Version; to: Version }
  /** `into` is the branch it goes to, when that’s known. `owner` is whose fork has the branch, on GitHub. */
  | { kind: 'pullRequest'; branch: string; into: string | null; owner?: string };

/** Slashes stay, because they are part of the address of branches and files. */
const path = (name: string) => name.split('/').map(encodeURIComponent).join('/');
const query = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');

export function pageUrl({ server, home }: Website, page: Page): string {
  switch (page.kind) {
    case 'project':
      return home;
    case 'branch':
      return {
        github: () => `${home}/tree/${path(page.branch)}`,
        gitlab: () => `${home}/-/tree/${path(page.branch)}`,
        bitbucket: () => `${home}/branch/${path(page.branch)}`,
        azure: () => `${home}?${query({ version: `GB${page.branch}` })}`,
        gitea: () => `${home}/src/branch/${path(page.branch)}`,
      }[server]();
    case 'commit':
      return `${home}/${{ github: 'commit', gitlab: '-/commit', bitbucket: 'commits', azure: 'commit', gitea: 'commit' }[server]}/${page.commit}`;
    case 'file':
      return fileUrl(server, home, page);
    case 'compare':
      return compareUrl(server, home, page.from, page.to);
    case 'pullRequest':
      return pullRequestUrl(server, home, page);
  }
}

function fileUrl(server: Server, home: string, { commit, path: file, lines }: Extract<Page, { kind: 'file' }>): string {
  if (server === 'azure') {
    const range: Record<string, string> = lines
      ? // The end is the start of the line after the last one.
        { line: String(lines.from), lineEnd: String(lines.to + 1), lineStartColumn: '1', lineEndColumn: '1' }
      : {};
    return `${home}?${query({ path: `/${file}`, version: `GC${commit}`, ...range, _a: 'contents' })}`;
  }
  const base = { github: 'blob', gitlab: '-/blob', bitbucket: 'src', gitea: 'src/commit' }[server];
  const url = `${home}/${base}/${commit}/${path(file)}`;
  if (!lines) return url;
  const { from, to } = lines;
  const range = from === to;
  if (server === 'gitlab') return `${url}#L${from}${range ? '' : `-${to}`}`;
  if (server === 'bitbucket') return `${url}#lines-${from}${range ? '' : `:${to}`}`;
  // GitHub shows Markdown as a page, where lines can’t be marked.
  const plain = server === 'github' && /\.(md|markdown)$/i.test(file) ? '?plain=1' : '';
  return `${url}${plain}#L${from}${range ? '' : `-L${to}`}`;
}

function compareUrl(server: Server, home: string, from: Version, to: Version): string {
  const [a, b] = [path(from.name), path(to.name)];
  if (server === 'gitlab') return `${home}/-/compare/${a}...${b}`;
  if (server === 'bitbucket') return `${home}/branches/compare/${b}%0D${a}`;
  if (server === 'azure') {
    const prefix = { branch: 'GB', tag: 'GT', commit: 'GC' };
    return `${home}/branchCompare?${query({ baseVersion: prefix[from.kind] + from.name, targetVersion: prefix[to.kind] + to.name })}`;
  }
  return `${home}/compare/${a}...${b}`;
}

function pullRequestUrl(server: Server, home: string, { branch, into, owner }: Extract<Page, { kind: 'pullRequest' }>): string {
  switch (server) {
    case 'gitlab':
      return `${home}/-/merge_requests/new?${query({ 'merge_request[source_branch]': branch, ...(into ? { 'merge_request[target_branch]': into } : {}) })}`;
    case 'bitbucket':
      return `${home}/pull-requests/new?${query({ source: branch, ...(into ? { dest: into } : {}) })}`;
    case 'azure':
      return `${home}/pullrequestcreate?${query({ sourceRef: branch, ...(into ? { targetRef: into } : {}) })}`;
    default: {
      // GitHub and Gitea take both branches in the path. A colon separates the owner of a fork.
      const head = `${owner ? `${encodeURIComponent(owner)}:` : ''}${path(branch)}`;
      return `${home}/compare/${into ? `${path(into)}...` : ''}${head}${server === 'github' ? '?expand=1' : ''}`;
    }
  }
}
