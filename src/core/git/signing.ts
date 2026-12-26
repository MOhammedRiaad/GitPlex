import { execFile } from 'node:child_process';
import { access, lstat, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Signature, Signing, SigningKey } from '../../shared/types';
import type { Repository } from './repository';
import { assertSafeRef } from './safePath';

/** Signing commits, so that others can check who made them. */

export const SIGNING_SETTINGS = ['commit.gpgSign', 'gpg.format', 'user.signingKey'] as const;
const MAX_SSH_PUB_BYTES = 64 * 1024;
const GPG_TIMEOUT_MS = 10_000;
const GPG_MAX_BUFFER = 4 * 1024 * 1024;

const STATUS: Record<string, Signature['status']> = {
  G: 'good',
  U: 'good',
  B: 'bad',
  X: 'expired',
  Y: 'expired',
  R: 'expired',
};

export async function readSignature(repo: Repository, oid: string): Promise<Signature | null> {
  assertSafeRef(oid, 'commit');
  const { stdout: raw } = await repo.read(['cat-file', 'commit', oid]);
  const header = raw.slice(0, raw.indexOf('\n\n'));
  if (!/^gpgsig(-sha256)? /m.test(header)) return null;
  // Never let repo-local .git/config override gpg.program / gpg.ssh.program when passively inspecting commits.
  const [localGpg, localSsh] = await Promise.all([
    repo.setting('gpg.program', '--local'),
    repo.setting('gpg.ssh.program', '--local'),
  ]);
  const overrides: string[] = [];
  if (localGpg !== null) {
    const trusted = (await trustedConfigProgram(repo, 'gpg.program')) ?? 'gpg';
    overrides.push('-c', `gpg.program=${trusted}`);
  }
  if (localSsh !== null) {
    const trusted = (await trustedConfigProgram(repo, 'gpg.ssh.program')) ?? 'ssh-keygen';
    overrides.push('-c', `gpg.ssh.program=${trusted}`);
  }
  // Checking can fail in many ways, such as a missing program, and none of them says anything bad.
  const { stdout } = await repo.read([...overrides, 'log', '-1', '--format=%G?%x00%GS', oid, '--'], { okCodes: [0, 128] });
  const [code = '', signer = ''] = stdout.trim().split('\0');
  return { status: STATUS[code] ?? 'unchecked', signer: signer || null };
}

/** Reads a program setting strictly from global/system config, ignoring repo-local `.git/config`. */
async function trustedConfigProgram(repo: Repository, key: string): Promise<string | null> {
  const globalVal = await repo.setting(key, '--global');
  if (globalVal && globalVal.trim() !== '') return globalVal.trim();
  const systemVal = await repo.setting(key, '--system');
  if (systemVal && systemVal.trim() !== '') return systemVal.trim();
  return null;
}

/** Reads the first line of a public SSH key. */
export function parsePublicKey(text: string): { comment: string } | null {
  const match = /^(?:ssh|ecdsa|sk)-\S+ [A-Za-z0-9+/=]+(?: (.*))?$/.exec(text.split(/\r?\n/)[0]!.trim());
  return match ? { comment: match[1]?.trim() ?? '' } : null;
}

/** Parses `gpg --list-secret-keys --with-colons`, and leaves out keys that can’t sign. */
export function parseSecretKeys(output: string): SigningKey[] {
  const keys: (SigningKey & { usable: boolean })[] = [];
  let expectsId = false;
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split(':');
    if (fields[0] === 'sec') {
      const unusable = /[reidn]/.test(fields[1] ?? '');
      keys.push({ format: 'openpgp', key: '', label: '', usable: !unusable && (fields[11] ?? '').includes('S') });
      expectsId = true;
    } else if (fields[0] === 'fpr' && expectsId) {
      // The next ones belong to parts of the key.
      keys.at(-1)!.key = fields[9] ?? '';
      expectsId = false;
    } else if (fields[0] === 'uid' && keys.length > 0) {
      const key = keys.at(-1)!;
      // GPG encodes non-ASCII UTF-8 bytes and colons as \xNN escapes.
      key.label ||= decodeGpgUid(fields[9] ?? '');
    }
  }
  return keys.filter(({ usable, key }) => usable && key).map(({ usable: _usable, ...key }) => ({ ...key, label: key.label || key.key }));
}

function decodeGpgUid(raw: string): string {
  const chunks: Buffer[] = [];
  for (const match of raw.matchAll(/\\x([0-9a-f]{2})|\\\\|([^\\]+|\\)/gi)) {
    if (match[1]) chunks.push(Buffer.from([parseInt(match[1], 16)]));
    else if (match[0] === '\\\\') chunks.push(Buffer.from('\\'));
    else chunks.push(Buffer.from(match[2]!, 'utf8'));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function sshKeys(): Promise<SigningKey[]> {
  const folder = join(homedir(), '.ssh');
  const files = (await readdir(folder).catch((): string[] => [])).filter((name) => name.endsWith('.pub')).sort();
  const keys = await Promise.all(
    files.map(async (name): Promise<SigningKey | null> => {
      const path = join(folder, name);
      const info = await lstat(path).catch(() => null);
      if (!info?.isFile() || info.size > MAX_SSH_PUB_BYTES) return null;
      const parsed = parsePublicKey(await readFile(path, 'utf8').catch(() => ''));
      const label = parsed?.comment ? `${name.slice(0, -4)} (${parsed.comment})` : name.slice(0, -4);
      return parsed && { format: 'ssh', key: path.replaceAll('\\', '/'), label };
    }),
  );
  return keys.filter((key) => key !== null);
}

/** Finds a trusted `gpg` binary without using a shell or repo-local `.git/config`. */
async function resolveGpgProgram(repo: Repository): Promise<string> {
  const configured = await trustedConfigProgram(repo, 'gpg.program');
  if (configured) return configured;
  if (process.platform === 'win32') {
    const execPath = (await repo.read(['--exec-path']).catch(() => null))?.stdout.trim();
    if (execPath) {
      for (const relative of ['../../../usr/bin/gpg.exe', '../../usr/bin/gpg.exe']) {
        const candidate = resolve(execPath, relative);
        if (await access(candidate).then(() => true, () => false)) return candidate;
      }
    }
  }
  return 'gpg';
}

function runDirect(program: string, args: readonly string[]): Promise<string> {
  return new Promise((resolveOutput) => {
    execFile(
      program,
      args,
      { timeout: GPG_TIMEOUT_MS, maxBuffer: GPG_MAX_BUFFER, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => resolveOutput(error ? '' : stdout),
    );
  });
}

async function gpgKeys(repo: Repository): Promise<SigningKey[]> {
  // Asking creates the folder for keys when there is none, and then there are no keys anyway.
  const { GNUPGHOME, APPDATA } = process.env;
  // On Windows, the GPG that comes with Git writes paths as /c/folder.
  const own = process.platform === 'win32' ? GNUPGHOME?.replace(/^\/([a-z])\//i, '$1:/') : GNUPGHOME;
  const homes = own ? [own] : [join(homedir(), '.gnupg'), ...(APPDATA ? [join(APPDATA, 'gnupg')] : [])];
  const found = await Promise.all(homes.map((path) => access(path).then(() => true, () => false)));
  if (!found.includes(true)) return [];
  const program = await resolveGpgProgram(repo);
  const stdout = await runDirect(program, ['--batch', '--list-secret-keys', '--with-colons']);
  return parseSecretKeys(stdout);
}

export async function readSigning(repo: Repository): Promise<Signing> {
  const [enabled, format, key, ssh, gpg] = await Promise.all([
    repo.setting('commit.gpgSign', '--type=bool'),
    repo.setting('gpg.format'),
    repo.setting('user.signingKey'),
    sshKeys(),
    gpgKeys(repo),
  ]);
  const canUseSsh = repo.supports(2, 34);
  const keys = [...(canUseSsh ? ssh : []), ...gpg];
  const current = keys.find((candidate) => candidate.format === (format ?? 'openpgp') && sameKey(candidate, key));
  return { enabled: enabled === 'true', key: current?.key ?? key, keys, ssh: canUseSsh };
}

/** GPG keys can be named by the end of their ID, or by an email address. */
function sameKey({ format, key, label }: SigningKey, name: string | null): boolean {
  if (!name) return false;
  if (format === 'ssh') return key === name.replaceAll('\\', '/').replace(/^~(?=\/)/, homedir().replaceAll('\\', '/'));
  return key.endsWith(name.replace(/^0x|!$/g, '').toUpperCase()) || label.includes(name);
}
