import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repository } from './repository';
import { resolveContained } from './safePath';

const MAX_BYTES = 5 * 1024 * 1024;

export const ATTRIBUTES = '.gitattributes';

export interface AttributesFile {
  /** Null when it doesn’t exist yet. */
  content: Buffer | null;
  /** Whether GitPlex can’t add a line to it: it’s a link, very large, or in an encoding that Git doesn’t read. */
  unusable: boolean;
}

export async function readAttributes(repo: Repository): Promise<AttributesFile> {
  const path = join(repo.root, ATTRIBUTES);
  const [{ inside }, info] = await Promise.all([
    resolveContained(repo.root, path, { noFollowLeaf: true }),
    lstat(path).catch(() => null),
  ]);
  if (!info) return { content: null, unusable: !inside };
  if (!inside || !info.isFile() || info.size > MAX_BYTES) return { content: null, unusable: true };
  const content = await readFile(path);
  return { content, unusable: content.includes(0) || (content[0] === 0xff && content[1] === 0xfe) };
}

/** Rules further down win, so this goes first and leaves the others in charge of their files. */
export function withFirstLine(content: Buffer | null, line: string): Buffer {
  const end = content?.includes('\r\n') ? '\r\n' : '\n';
  // Some Windows editors start a file with this mark, and it has to stay in front.
  const mark = content && content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf ? 3 : 0;
  const old = content ?? Buffer.alloc(0);
  return Buffer.concat([old.subarray(0, mark), Buffer.from(`${line}${end}`), old.subarray(mark)]);
}
