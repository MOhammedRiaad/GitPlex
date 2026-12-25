import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import type { PatchSource } from '../../shared/types';
import { runInternal, withTemporaryIndex } from '../undo/moment';
import { GitError } from './errors';
import type { Repository } from './repository';
import { assertSafeRef } from './safePath';

/** Changes and commits as a file, to send to someone or to get from someone. */

const MAX_SIZE = 50 * 1024 * 1024;

/** The output has to fit anyone’s Git, whatever the settings are here. */
const SETTINGS = ['-c', 'diff.suppressBlankEmpty=false', '-c', 'diff.relative=false', '-c', 'format.subjectPrefix=PATCH', '-c', 'format.useAutoBase=false'];
const FORMAT = [
  '--binary',
  '--full-index',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--submodule=short',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];
const MAIL = ['--stdout', '--no-cover-letter', '--no-attach', '--no-thread', '--no-signoff', '--no-to', '--no-cc', '--no-add-header', '--no-notes', '--no-signature'];

export interface PatchFile {
  name: string;
  content: Buffer;
}

export async function writePatch(repo: Repository, source: PatchSource): Promise<PatchFile> {
  if ('staged' in source) {
    const content = await repo.readBuffer([...SETTINGS, 'diff', '--cached', ...FORMAT], { maxBuffer: MAX_SIZE });
    if (content.length === 0) throw new Error('Nothing is staged. Stage the changes that belong in the patch first.');
    return { name: 'changes.patch', content };
  }
  const last = assertSafeRef(source.last, 'commit');
  const after = source.after === null ? null : assertSafeRef(source.after, 'commit');
  const range = after ? [`${after}..${last}`] : ['-1', last];
  const [merges, commit] = await Promise.all([
    repo.commits(['--merges', ...(after ? [last, `^${after}`] : ['--no-walk', last])], 1),
    repo.find(last),
  ]);
  if (!commit) throw new Error('That commit wasn’t found.');
  if (merges.total > 0) throw new Error(after ? 'There’s a merge among these commits, and a patch can’t hold merges.' : 'This commit is a merge, and a patch can’t hold merges.');
  const content = await repo.readBuffer([...SETTINGS, 'format-patch', ...MAIL, ...FORMAT, ...range, '--'], { maxBuffer: MAX_SIZE });
  if (content.length === 0) throw new Error('There’s nothing to save. These commits don’t change any files.');
  return { name: `${slug(commit.subject)}.patch`, content };
}

const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function slug(subject: string): string {
  const words = subject.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  const trimmed = [...words].slice(0, 50).join('').replace(/-+$/, '');
  if (!trimmed || RESERVED_WINDOWS_NAME.test(trimmed)) return 'changes';
  return trimmed;
}

/** What a plan to apply a patch depends on. */
export interface PatchFacts {
  /** The name to show. */
  name: string;
  /** As commands take it. */
  file: string;
  /** Changes with the content. */
  id: string;
  problem: 'missing' | 'too-large' | 'not-a-patch' | null;
  /** Subjects of the commits in it, oldest first. Empty for a patch that only has changes. */
  commits: string[];
  paths: string[];
  /** Whether every line is as the patch expects it. */
  fits: boolean;
  /** Whether that’s also true for all commits at once. Git can’t follow a file that one adds and another renames. */
  fitsTogether: boolean;
  /** Files with Windows line breaks, in a patch that has others. Git would change them on the way. */
  keepBreaks: boolean;
  /** Someone is applying another one in a terminal. */
  busy: boolean;
}

/** Reads a file from a single open file descriptor, enforcing `isFile()` and `MAX_SIZE` without TOCTOU. */
async function readBoundedFile(path: string): Promise<{ kind: 'ok'; content: Buffer } | { kind: 'missing' | 'too-large' }> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(path, 'r');
    const info = await handle.stat();
    if (!info.isFile()) return { kind: 'missing' };
    if (info.size > MAX_SIZE) return { kind: 'too-large' };
    const content = await handle.readFile();
    if (content.length > MAX_SIZE) return { kind: 'too-large' };
    return { kind: 'ok', content };
  } catch {
    return { kind: 'missing' };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** Lightweight check for whether a patch file contains mailbox commits, without running `git apply`. */
export async function hasPatchCommits(path: string): Promise<boolean> {
  const loaded = await readBoundedFile(path);
  if (loaded.kind !== 'ok') return false;
  return subjects(loaded.content.toString('utf8')).length > 0;
}

export async function readPatchFile(repo: Repository, path: string): Promise<PatchFacts> {
  const file = path.replaceAll('\\', '/');
  const facts: PatchFacts = { name: basename(file), file, id: '', problem: 'missing', commits: [], paths: [], fits: false, fitsTogether: false, keepBreaks: false, busy: await repo.applying() };
  const loaded = await readBoundedFile(path);
  if (loaded.kind !== 'ok') return { ...facts, problem: loaded.kind };
  const { content } = loaded;
  const id = createHash('sha256').update(content).digest('hex').slice(0, 16);
  const { stdout, code } = await repo.read(['apply', '--numstat', '-z', '-'], { stdin: content, okCodes: [0, 1, 128] });
  // Each entry is two counts and the name, with tabs between them. For a renamed file it’s the new name.
  const paths = [...new Set(stdout.split('\0').flatMap((entry) => entry.split('\t').slice(2).join('\t') || []))];
  if (code !== 0 || paths.length === 0) return { ...facts, id, problem: 'not-a-patch' };
  const check = await repo.read(['apply', '--check', '--cached', '-'], { stdin: content, okCodes: [0, 1, 128] });
  const text = content.toString('utf8');
  const firstLine = text.slice(0, text.indexOf('\n') + 1);
  const keepBreaks = !firstLine.endsWith('\r\n') && text.includes('\r\n');
  const commits = subjects(text);
  const fitsTogether = check.code === 0;
  return {
    ...facts,
    id,
    problem: null,
    commits,
    paths,
    fits: fitsTogether || (commits.length > 1 && (await fitsInOrder(repo, content, keepBreaks))),
    fitsTogether,
    keepBreaks,
  };
}

/** Trying longer series takes longer than adding them. */
const MAX_TRIES = 100;

/** Tries one commit after the other on a copy of the index, so nothing really changes. */
async function fitsInOrder(repo: Repository, content: Buffer, keepBreaks: boolean): Promise<boolean> {
  // Latin1 keeps every byte as it is.
  const text = content.toString('latin1');
  const mails = splitMails(keepBreaks ? text : text.replaceAll('\r\n', '\n'));
  if (mails.length > MAX_TRIES) return false;
  return withTemporaryIndex(repo, async (env) => {
    try {
      for (const mail of mails) await runInternal(repo, ['apply', '--cached', '-'], { env, stdin: Buffer.from(mail, 'latin1') });
      return true;
    } catch (error) {
      if (error instanceof GitError) return false;
      throw error;
    }
  });
}

function splitMails(text: string): string[] {
  return text.split(/^(?=From [0-9a-f]{40,64} Mon Sep 17 00:00:00 2001\r?$)/m).filter((mail) => mail.trim() !== '');
}

/** The first line of each message in a patch made from commits, which has the form of a mailbox. */
export function subjects(text: string): string[] {
  return splitMails(text.replaceAll('\r\n', '\n')).flatMap((mail) => {
    const header = mail.slice(0, mail.indexOf('\n\n') + 1);
    if (!/^From: /m.test(header)) return [];
    const subject = /^Subject: (.*(?:\n[ \t].*)*)/m.exec(header);
    if (!subject) return [];
    return [decodeWords(subject[1]!).replace(/^(?:\[[^\]]*PATCH[^\]]*\]\s*)+/, '')];
  });
}

/** Mail headers only have plain characters. Others are encoded as words such as =?UTF-8?q?caf=C3=A9?=. */
function decodeWords(header: string): string {
  return header
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/\n[ \t]+/g, ' ')
    .replace(/(?:=\?utf-8\?[bq]\?[^?]*\?=)+/gi, (words) =>
      Buffer.concat(
        [...words.matchAll(/=\?utf-8\?([bq])\?([^?]*)\?=/gi)].map(([, kind, text]) =>
          kind!.toLowerCase() === 'b'
            ? Buffer.from(text!, 'base64')
            : Buffer.from(text!.replaceAll('_', ' ').replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1'),
        ),
      ).toString('utf8'),
    );
}
