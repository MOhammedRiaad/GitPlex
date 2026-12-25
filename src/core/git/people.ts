import type { Person } from '../../shared/types';
import type { Repository } from './repository';
import { identityFrom, readSettings } from './settings';

/** Enough to know who works on a project now. */
const RECENT = 2000;
const MAX_PEOPLE = 100;

/** Who made commits lately, the most active first, without the user. */
export async function readPeople(repo: Repository): Promise<Person[]> {
  const [log, own] = await Promise.all([
    repo.read(['log', '-z', `--max-count=${RECENT}`, '--format=%aN%x00%aE', '--branches', '--remotes', '--'], { okCodes: [0, 128] }),
    readSettings(repo).then(identityFrom),
  ]);
  const fields = log.stdout.split('\0');
  const people = new Map<string, Person & { commits: number }>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [name, email] = [fields[index]!, fields[index + 1]!];
    const key = email.toLowerCase();
    if (!name || !email || key === own.email?.toLowerCase()) continue;
    const known = people.get(key);
    // The newest commit has the name that the person uses now.
    if (known) known.commits++;
    else people.set(key, { name, email, commits: 1 });
  }
  return [...people.values()].sort((a, b) => b.commits - a.commits).slice(0, MAX_PEOPLE).map(({ name, email }) => ({ name, email }));
}
