import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repository } from './repository';

/** What a plan to ignore a file depends on. */
export interface IgnoreFacts {
  /** The file with the rules. Inside the repository’s own folder for rules that nobody else gets. */
  file: string;
  /** Null when it doesn’t exist yet. */
  content: Buffer | null;
  /** Why the file can’t get another line. */
  unusable: 'link' | 'encoding' | null;
  /** Whether a rule for it is already there. */
  hasRule: boolean;
  /** Of the file, or in the folder, what Git tracks. */
  tracked: string[];
  /** Every file that Git tracks. */
  all: string[];
  /** It belongs to a repository inside this one. */
  nested: boolean;
}

export async function readIgnoring(repo: Repository, path: string, shared: boolean): Promise<IgnoreFacts> {
  const file = shared ? '.gitignore' : join(repo.commonDir, 'info', 'exclude').replaceAll('\\', '/');
  const onDisk = shared ? join(repo.root, file) : file;
  const [info, rule, index] = await Promise.all([
    lstat(onDisk).catch(() => null),
    // Usually Git only says this about files that it doesn’t track.
    repo.read(['check-ignore', '--quiet', '--no-index', '--', path], { okCodes: [0, 1, 128] }),
    repo.read(['ls-files', '--stage', '-z']),
  ]);
  const content = info?.isFile() ? await readFile(onDisk) : null;
  const entries = index.stdout.split('\0').flatMap((entry) => {
    const tab = entry.indexOf('\t');
    return tab === -1 ? [] : [{ mode: entry.slice(0, 6), path: entry.slice(tab + 1) }];
  });
  const plain = path.replace(/\/$/, '');
  const files = [...new Set(entries.filter(({ mode }) => mode !== '160000').map((entry) => entry.path))];
  return {
    file,
    content,
    // Git doesn’t follow links here, and Windows tools like to write files in UTF-16.
    unusable: info && !info.isFile() ? 'link' : content && isUtf16(content) ? 'encoding' : null,
    hasRule: rule.code === 0,
    tracked: files.filter((candidate) => candidate === plain || candidate.startsWith(`${plain}/`)),
    all: files,
    nested: entries.some((entry) => entry.mode === '160000' && (plain === entry.path || plain.startsWith(`${entry.path}/`))),
  };
}

function isUtf16(content: Buffer): boolean {
  return (content[0] === 0xff && content[1] === 0xfe) || (content[0] === 0xfe && content[1] === 0xff) || content.includes(0);
}

/** Adds a line at the end, with the line breaks the file already has. */
export function withLine(content: Buffer | null, line: string): Buffer {
  const end = content?.includes('\r\n') ? '\r\n' : '\n';
  const needsBreak = content !== null && content.length > 0 && content.at(-1) !== 0x0a;
  return Buffer.concat([content ?? Buffer.alloc(0), Buffer.from(`${needsBreak ? end : ''}${line}${end}`)]);
}
