import type { Connection } from '../../shared/types';
import { GitError } from './errors';
import { readRemotes } from './remotes';
import type { Repository } from './repository';
import { sshKeys } from './signing';

/** Tests a remote, and says in plain words what’s wrong with the connection. */

/** Someone may have to sign in first, in a window that Git’s own helper opens. */
const TIMEOUT = 120_000;
/** Never created, because the push is only a rehearsal. */
const TRIAL = 'refs/heads/gitplex-connection-test';

export type Way = 'https' | 'http' | 'ssh' | 'git' | 'folder';

export interface Place {
  way: Way;
  host: string;
  /** Whom SSH signs in as, which is “git” on most servers. */
  user: string | null;
}

export interface Facts {
  /** Files with public SSH keys on this computer. */
  keys: readonly string[];
  /** Whether Git has something that remembers sign-ins. */
  remembers: boolean;
}

export function readPlace(address: string): Place {
  const url = /^([a-z][a-z0-9+.-]*):\/\/(?:([^/@]*)@)?(\[[^\]]+\]|[^/:]*)/i.exec(address);
  if (url) {
    const scheme = url[1]!.toLowerCase();
    if (scheme === 'https' || scheme === 'http' || scheme === 'git') return { way: scheme, host: url[3]!, user: null };
    if (/^(?:git\+)?ssh(?:\+git)?$/.test(scheme)) return { way: 'ssh', host: url[3]!, user: url[2]?.split(':')[0] || null };
    return { way: 'folder', host: '', user: null };
  }
  // A single letter is a drive on Windows.
  const short = /^(?:([^@/\\:]+)@)?([^:/\\]{2,}):/.exec(address);
  return short ? { way: 'ssh', host: short[2]!, user: short[1] ?? null } : { way: 'folder', host: '', user: null };
}

type Finding = { problem: string; advice: string[] };
type Explain = (place: Place, facts: Facts) => Finding;

/** The first one that fits says it. Special reasons come before the general ones they also match. */
const FINDINGS: [RegExp, Explain][] = [
  [
    /REMOTE HOST IDENTIFICATION HAS CHANGED/i,
    ({ host }) => ({
      problem: `${host} isn’t the server your computer remembers.`,
      advice: [
        'The server may have a new key, or someone may be between you and it. So don’t send anything yet.',
        `Ask whoever runs ${host}, or look for its new fingerprint on its own website.`,
        `If the new key is right, forget the old one in a terminal with “ssh-keygen -R ${host}”, and test again.`,
      ],
    }),
  ],
  [
    /Host key verification failed|No .* host key is known/i,
    ({ host, user }) => ({
      problem: `Your computer hasn’t connected to ${host} before, and has to know that it’s the right server.`,
      advice: [
        `Run “ssh -T ${user ?? 'git'}@${host}” in a terminal.`,
        `It shows the fingerprint of the server. Compare it with the one on the website of ${host}, and type “yes” if they match.`,
      ],
    }),
  ],
  [
    /Permission denied \(|Too many authentication failures|Load key .*: |no matching host key/i,
    ({ host }, { keys }) => ({
      problem: `${host} doesn’t know your SSH key.`,
      advice:
        keys.length > 0
          ? [
              `Open ${keys[0]} and copy its one line.${keys.length > 1 ? ` You have ${keys.length} keys, so take the one you use for this server.` : ''}`,
              `Add it to your account on ${host}, under SSH keys.`,
              'If it’s there already, the key may have a passphrase. Run “ssh-add” in a terminal once, so that Git can use it.',
            ]
          : [
              'There’s no SSH key on this computer yet. Run “ssh-keygen -t ed25519” in a terminal to make one.',
              `Then add the one line in the file that ends with .pub to your account on ${host}, under SSH keys.`,
              'Or use the address that starts with https:// instead, and sign in without a key.',
            ],
    }),
  ],
  [
    /cannot (?:run|spawn) .*ssh|ssh: (?:command )?not found/i,
    () => ({ problem: 'Git didn’t find the program for SSH.', advice: ['Install OpenSSH, or use the address that starts with https:// instead.'] }),
  ],
  [
    /SAML|single sign-on|\bSSO\b/i,
    ({ host }) => ({
      problem: 'The organization that owns this repository wants you to confirm your sign-in with it.',
      advice: [`Sign in on ${host || 'the website'}, and allow your key or token for that organization in your account settings.`],
    }),
  ],
  [
    /unauthenticated git protocol|port 9418/i,
    () => ({ problem: 'The server doesn’t accept addresses that start with git:// anymore.', advice: ['Change the address so that it starts with https:// instead.'] }),
  ],
  [
    /HTTP 407|Proxy (?:CONNECT|Authentication)|from proxy|resolve proxy/i,
    () => ({
      problem: 'The proxy between you and the internet doesn’t let Git through.',
      advice: ['Ask whoever runs your network for the address of the proxy.', 'Then tell Git with “git config --global http.proxy” and that address.'],
    }),
  ],
  [
    /SSL|certificate|schannel|TLS/i,
    ({ host }) => ({
      problem: `Git can’t confirm that this is really ${host}.`,
      advice: [
        'Check the date and time of your computer. A wrong one makes certificates look expired.',
        'In companies, a security program often sits in between. Ask your IT department for its certificate.',
        'Don’t turn the check off. Then others could read or change what you send.',
      ],
    }),
  ],
  [
    /Could not resolve host|Name or service not known|nodename nor servname|No such host|Temporary failure in name resolution/i,
    ({ host }) => ({
      problem: `There’s no server named ${host}, or you’re offline.`,
      advice: ['Open a website to see whether you’re online.', `Check the spelling of “${host}” in the address.`, 'Servers of companies often need a VPN.'],
    }),
  ],
  [
    /Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|\b401\b|Invalid username or (?:password|token)|Password authentication is not supported/i,
    ({ host }, { remembers }) => ({
      problem: `You’re not signed in to ${host || 'the server'}, or the saved sign-in is out of date.`,
      advice: [
        'Run “git fetch” in a terminal, and sign in when it asks.',
        `Most servers want a token there, not the password of your account. You make one in your account settings on ${host || 'the website'}.`,
        ...(remembers ? [] : ['Git has nothing that remembers sign-ins yet. Install Git Credential Manager, so that you only do this once.']),
      ],
    }),
  ],
  [
    /\b403\b|Permission to .* denied|Write access to repository not granted|not allowed to push|insufficient permission|read[- ]only|DENIED/i,
    ({ host }) => ({
      problem: `${host || 'The server'} knows you, but doesn’t allow this.`,
      advice: ['Ask the owner of the repository for access.', 'If you have several accounts, Git may be signed in with the wrong one.'],
    }),
  ],
  [
    /Repository not found|does not appear to be a git repository|\b404\b|repository '.*' not found|project you were looking for could not be found|does not exist/i,
    ({ way, host }) =>
      way === 'folder'
        ? { problem: 'There’s no Git repository in that folder.', advice: ['It may have moved, or its drive isn’t connected. Change the address if it’s somewhere else now.'] }
        : {
            problem: 'The server has no such repository, or you have no access to it.',
            advice: [
              `Open the address in your browser. If you see the page there, Git is probably signed in to ${host} with another account.`,
              'Check the spelling. The repository may also have been renamed or deleted.',
              'If it’s private, ask its owner for access. Servers say “not found” to people without it.',
            ],
          },
  ],
  [
    /\b(?:429|50[0-4])\b/,
    ({ host }) => ({ problem: `${host || 'The server'} has trouble right now.`, advice: ['Try again in a few minutes.', 'Many services have a status page that says more.'] }),
  ],
  [
    /timed? ?out|Connection (?:refused|reset|closed)|Failed to connect|unable to access|Network is unreachable|No route to host|unexpected disconnect|remote end hung up/i,
    ({ host, way }) => ({
      problem: `${host || 'The server'} didn’t answer.`,
      advice: [
        'Check your connection. Servers of companies often need a VPN.',
        ...(way === 'ssh' ? ['Some networks block SSH. The address that starts with https:// usually works there.'] : ['A firewall or proxy may block it.']),
      ],
    }),
  ],
];

export function diagnose(output: string, place: Place, facts: Facts): Finding {
  for (const [pattern, explain] of FINDINGS) if (pattern.test(output)) return explain(place, facts);
  return { problem: 'Git couldn’t connect, and didn’t give a reason that GitPlex knows.', advice: ['Read what Git said below.'] };
}

function explain(error: unknown, address: string, facts: Facts): Finding & { details: string } {
  if (!(error instanceof GitError)) throw error;
  const place = readPlace(address);
  if (error.kind === 'timeout') return { ...diagnose('timed out', place, facts), details: error.stderr };
  if (error.kind === 'git-missing' || error.kind === 'cancelled') throw error;
  return { ...diagnose(error.stderr, place, facts), details: error.stderr.trim().slice(0, 4000) };
}

/** Nothing gets downloaded or uploaded. */
export async function testConnection(repo: Repository, name: string, signal?: AbortSignal): Promise<Connection> {
  const remote = (await readRemotes(repo)).find((candidate) => candidate.name === name);
  if (!remote || name.startsWith('-')) throw new Error(`There’s no remote named “${name}”.`);
  if (!remote.url) return { reads: false, pushes: null, problem: 'This remote has no address.', advice: ['Change it, and enter one.'], details: '' };
  const [helper, keys] = await Promise.all([
    repo.read(['config', '--get-all', 'credential.helper'], { okCodes: [0, 1] }),
    sshKeys().catch(() => []),
  ]);
  const facts: Facts = { keys: keys.map(({ key }) => key), remembers: helper.stdout.trim() !== '' };
  const options = { signal, timeoutMs: TIMEOUT, wholeTree: true };
  try {
    await repo.read(['ls-remote', '--heads', name], options);
  } catch (error) {
    return { reads: false, pushes: null, ...explain(error, remote.url, facts) };
  }
  // Without a commit, there’s nothing that a push could name.
  if (!(await repo.resolve('HEAD'))) return { reads: true, pushes: null, problem: null, advice: [], details: '' };
  try {
    // Checks of the project would run too, and could take minutes.
    await repo.run(['-c', 'push.recurseSubmodules=no', 'push', '--dry-run', '--no-verify', '--no-signed', name, `HEAD:${TRIAL}`], options);
    return { reads: true, pushes: true, problem: null, advice: [], details: '' };
  } catch (error) {
    // Someone has a branch with that name, so the server did answer.
    if (error instanceof GitError && error.kind === 'non-fast-forward') return { reads: true, pushes: true, problem: null, advice: [], details: '' };
    return { reads: true, pushes: false, ...explain(error, remote.pushUrl ?? remote.url, facts) };
  }
}

