import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { readList } from './ignoring';
import type { Repository } from './repository';

/** Teams often keep one here, and tell everybody to set it up. */
const USUAL_PLACE = '.gitmessage';
const MAX_LENGTH = 20_000;

/** The text that commit messages start from, without the notes that Git leaves out, or null. */
export async function readTemplate(repo: Repository): Promise<string | null> {
  const { stdout, code } = await repo.read(['config', '--get', 'commit.template'], { okCodes: [0, 1] });
  const configured = code === 0 ? stdout.trim() : '';
  const file = configured.replace(/^~(?=[\\/])/, homedir());
  // Only the user can name a file outside the project. A link in the project doesn’t get to.
  const { content } = file && isAbsolute(file) ? await readList(resolve(file, '..'), file) : await readList(repo.root, join(repo.root, file || USUAL_PLACE));
  const text = (content?.toString('utf8') ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('#'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text === '' || text.length > MAX_LENGTH ? null : text;
}
