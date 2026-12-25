import type { DiskSpace } from '../../shared/types';
import type { Repository } from './repository';

/** What the history and ignored files take. Measuring every ignored file could take minutes, so it’s only a list. */
export async function readSpace(repo: Repository): Promise<DiskSpace> {
  const [counts, ignored] = await Promise.all([repo.read(['count-objects', '-v']), repo.ignored()]);
  return { history: parseHistorySize(counts.stdout), ignored: ignored.sort() };
}

/** Adds up what `git count-objects -v` reports, which is in units of 1024 bytes. */
export function parseHistorySize(output: string): number {
  const size = (name: string) => Number(new RegExp(`^${name}: (\\d+)`, 'm').exec(output)?.[1] ?? 0);
  return (size('size') + size('size-pack') + size('size-garbage')) * 1024;
}
