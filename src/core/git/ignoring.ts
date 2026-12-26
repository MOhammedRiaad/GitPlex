import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repository } from './repository';
import { resolveContained } from './safePath';

/** Cap ignore file reads so a huge or corrupt file can’t exhaust extension-host memory. */
const MAX_IGNORE_BYTES = 5 * 1024 * 1024;

/** What a plan to ignore a file depends on. */
export interface IgnoreFacts extends List {
  /** The file with the rules. Inside the repository’s own folder for rules that nobody else gets. */
  file: string;
  /** Whether a rule for it is already there. */
  hasRule: boolean;
  /** Of the file, or in the folder, what Git tracks. */
  tracked: string[];
  /** Every file that Git tracks. */
  all: string[];
  /** It belongs to a repository inside this one. */
  nested: boolean;
}

export async function readIgnoring(repo: Repository, rawPath: string, shared: boolean): Promise<IgnoreFacts> {
  const path = rawPath.replaceAll('\\', '/');
  const file = shared ? '.gitignore' : join(repo.commonDir, 'info', 'exclude').replaceAll('\\', '/');
  const base = shared ? repo.root : repo.commonDir;
  const onDisk = shared ? join(repo.root, file) : file;
  const checkArgs = shared
    ? ['-c', 'core.excludesFile=', 'check-ignore', '-v', '-z', '--no-index', '--stdin']
    : ['check-ignore', '--quiet', '--no-index', '--', path];
  const [{ content, unusable }, rule, index] = await Promise.all([
    readList(base, onDisk),
    // Usually Git only says this about files that it doesn’t track.
    repo.read(checkArgs, { okCodes: [0, 1, 128], ...(shared ? { stdin: `${path}\0` } : {}) }),
    repo.read(['ls-files', '--stage', '-z']),
  ]);
  const entries = index.stdout.split('\0').flatMap((entry) => {
    const tab = entry.indexOf('\t');
    return tab === -1 ? [] : [{ mode: entry.slice(0, 6), path: entry.slice(tab + 1) }];
  });
  const plain = path.replace(/\/$/, '');
  const files = [...new Set(entries.filter(({ mode }) => mode !== '160000').map((entry) => entry.path))];
  const hasSharedRule =
    rule.code === 0 &&
    (() => {
      // `-v -z` emits `<source>\0<linenum>\0<pattern>\0<pathname>\0`.
      const [source = '', , pattern = ''] = rule.stdout.split('\0');
      // Git also answers with a rule that takes a file out again, such as “!keep.log”.
      return source !== '' && !source.replaceAll('\\', '/').endsWith('/info/exclude') && !pattern.startsWith('!');
    })();
  const untrackedNested = rule.code === 128 && /in submodule/i.test(rule.stderr);
  return {
    file,
    content,
    unusable,
    hasRule: shared ? hasSharedRule : rule.code === 0,
    tracked: files.filter((candidate) => candidate === plain || candidate.startsWith(`${plain}/`)),
    all: files,
    nested: untrackedNested || entries.some((entry) => entry.mode === '160000' && (plain === entry.path || plain.startsWith(`${entry.path}/`))),
  };
}

/** A file with one thing on each line. */
export interface List {
  /** Null when it doesn’t exist yet. */
  content: Buffer | null;
  /** Why the file can’t get another line. */
  unusable: 'link' | 'encoding' | 'too-large' | null;
}

export async function readList(base: string, file: string): Promise<List> {
  const [contained, info] = await Promise.all([resolveContained(base, file, { noFollowLeaf: true }), lstat(file).catch(() => null)]);
  const escaped = !contained.inside;
  const tooLarge = !escaped && info?.isFile() && info.size > MAX_IGNORE_BYTES;
  let content: Buffer | null = null;
  if (!escaped && !tooLarge && info?.isFile()) {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(file, 'r');
      const fdInfo = await handle.stat();
      if (fdInfo.isFile() && fdInfo.size <= MAX_IGNORE_BYTES) content = await handle.readFile();
    } catch {
      content = null;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
  // Git doesn’t follow links here, and Windows tools like to write files in UTF-16.
  return { content, unusable: escaped || (info && !info.isFile()) ? 'link' : tooLarge ? 'too-large' : content && isUtf16(content) ? 'encoding' : null };
}

function isUtf16(content: Buffer): boolean {
  return (content[0] === 0xff && content[1] === 0xfe) || (content[0] === 0xfe && content[1] === 0xff) || content.includes(0);
}

/** Adds a line at the end, with the line breaks the file already has. */
export function withLine(content: Buffer | null, line: string): Buffer {
  if (/[\r\n\0]/.test(line)) throw new Error('Ignore patterns cannot contain line breaks.');
  const end = content?.includes('\r\n') ? '\r\n' : '\n';
  // A lone carriage return doesn’t end a line for Git.
  const needsBreak = content !== null && content.length > 0 && content.at(-1) !== 0x0a;
  return Buffer.concat([content ?? Buffer.alloc(0), Buffer.from(`${needsBreak ? end : ''}${line}${end}`)]);
}
