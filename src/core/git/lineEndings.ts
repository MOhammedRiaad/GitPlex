import { type AttributesFile, readAttributes } from './attributes';
import type { Repository } from './repository';

/** What a plan to use the same line endings everywhere depends on. */
export interface LineEndingFacts extends AttributesFile {
  /** Files that Git stores with Windows line endings, although nothing asks for that. */
  affected: string[];
  /** Files with changes in more than their line endings. */
  edited: string[];
  /** Whether a rule for all files already says to treat them as text, or not to. */
  rule: 'text' | 'binary' | null;
  /** Whether Git refuses files whose line endings would change. */
  strict: boolean;
}

export async function readLineEndings(repo: Repository): Promise<LineEndingFacts> {
  const [stored, changes, setting, attributes] = await Promise.all([
    repo.read(['ls-files', '--eol', '-z']),
    repo.read(['diff', '--numstat', '-z', '--ignore-cr-at-eol']),
    repo.read(['config', '--get', 'core.safecrlf'], { okCodes: [0, 1] }),
    readAttributes(repo),
  ]);
  return {
    ...attributes,
    affected: storedWithReturns(stored.stdout),
    // Older versions list the others too, without any changed lines.
    edited: changes.stdout.split('\0').flatMap((entry) => {
      const [added, removed, path] = entry.split('\t');
      return !path || (added === '0' && removed === '0') ? [] : [path];
    }),
    rule: ruleForAll(attributes.content),
    strict: /^(?:true|yes|on|1)$/i.test(setting.stdout.trim()),
  };
}

/** Each entry has what’s stored, what’s on disk and the rule, then a tab and the name. */
function storedWithReturns(output: string): string[] {
  const found = output.split('\0').flatMap((entry) => {
    const tab = entry.indexOf('\t');
    const facts = entry.slice(0, Math.max(tab, 0));
    return /^i\/(?:crlf|mixed)\s/.test(facts) && !/attr\/-text\b/.test(facts) ? [entry.slice(tab + 1)] : [];
  });
  return [...new Set(found)];
}

function ruleForAll(content: Buffer | null): LineEndingFacts['rule'] {
  let rule: LineEndingFacts['rule'] = null;
  for (const line of (content?.toString('utf8') ?? '').split(/\r?\n/)) {
    const [pattern, ...words] = line.trim().split(/\s+/);
    if (pattern !== '*' && pattern !== '**') continue;
    for (const word of words) {
      if (word === 'text' || word === 'text=auto') rule = 'text';
      else if (word === '-text' || word === 'binary') rule = 'binary';
    }
  }
  return rule;
}
