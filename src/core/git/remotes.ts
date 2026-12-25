import { hidePassword } from '../../shared/quote';
import type { Remote } from '../../shared/types';
import type { Repository } from './repository';

export async function readRemotes(repo: Repository): Promise<Remote[]> {
  const [names, settings] = await Promise.all([
    repo.remotes(),
    repo.read(['config', '-z', '--get-regexp', '^remote\\..*\\.(url|pushurl)$'], { okCodes: [0, 1] }),
  ]);
  return parseRemotes(names, settings.stdout);
}

/** Combines the names with the output of `git config -z --get-regexp`. */
export function parseRemotes(names: readonly string[], output: string): Remote[] {
  const values = new Map<string, string>();
  for (const entry of output.split('\0')) {
    const newline = entry.indexOf('\n');
    // A remote can have several addresses, and Git fetches from the first one.
    if (newline > 0 && !values.has(entry.slice(0, newline))) values.set(entry.slice(0, newline), entry.slice(newline + 1));
  }
  return names.map((name) => {
    const url = values.get(`remote.${name}.url`) ?? '';
    const pushUrl = values.get(`remote.${name}.pushurl`);
    return {
      name,
      url: hidePassword(url),
      hasPassword: hidePassword(url) !== url,
      pushUrl: pushUrl === undefined || pushUrl === url ? null : hidePassword(pushUrl),
    };
  });
}
