import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repository } from './repository';

/**
 * Uncommitted changes that wait in the stash while an action runs. When the action stops at conflicts,
 * they stay there until it’s finished or aborted. The stash is in the user’s own list the whole time, so
 * whatever happens in between, nobody has to know about this file to find it.
 */
const NOTE = 'gitplex-aside';

const note = (repo: Repository) => join(repo.gitDir, NOTE);

async function newestStash(repo: Repository): Promise<string | null> {
  return (await repo.stashes())[0]?.oid ?? null;
}

/** Runs the command that stashes, and remembers which stash it made. */
export async function putAside(repo: Repository, args: string[], signal?: AbortSignal): Promise<void> {
  const before = await newestStash(repo);
  try {
    await repo.run(args, { signal });
  } finally {
    // Even when something went wrong on the way, the changes may be in there by now.
    const after = await newestStash(repo);
    if (after !== null && after !== before) await writeFile(note(repo), after);
  }
  // Git doesn’t call it an error when there’s nothing it can stash. Bringing back “the newest stash” would then get an older one.
  if ((await newestStash(repo)) === before) throw new Error('Git couldn’t put your changes aside, so nothing was done.');
}

/** The stash that still waits, or null when nothing does. Someone may have used or deleted it since. */
export async function waitingAside(repo: Repository): Promise<string | null> {
  const oid = (await readFile(note(repo), 'utf8').catch(() => '')).trim();
  return oid && (await repo.stashes()).some((stash) => stash.oid === oid) ? oid : null;
}

/** nothing: there was none. waiting: the action isn’t finished. stuck: it’s still in the stash. */
export type Return = 'nothing' | 'waiting' | 'back' | 'conflicts' | 'stuck';

export async function bringBack(repo: Repository): Promise<Return> {
  const oid = await waitingAside(repo);
  if (!oid) return 'nothing';
  if ((await repo.inProgress()) !== null) return 'waiting';
  const pop = async (...flags: string[]): Promise<boolean> => {
    const position = (await repo.stashes()).findIndex((stash) => stash.oid === oid);
    return repo.run(['stash', 'pop', ...flags, `stash@{${position}}`]).then(
      () => true,
      () => false,
    );
  };
  const attempt = async (...flags: string[]): Promise<Return> => {
    if (await pop(...flags)) return 'back';
    return (await repo.status()).conflicted.length > 0 ? 'conflicts' : 'stuck';
  };
  if ((await repo.status()).conflicted.length > 0) return 'stuck';
  let result = await attempt('--index');
  // What was staged doesn’t fit anymore. Git found that out before it changed anything.
  if (result === 'stuck') result = await attempt();
  await rm(note(repo), { force: true });
  return result;
}
