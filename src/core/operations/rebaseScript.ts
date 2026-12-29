import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isObjectId, type Repository } from '../git/repository';

/** Instructions for an interactive rebase, prepared so that Git never has to open an editor. */
export interface RebaseScript {
  /** Lines for Git’s todo list, oldest commit first. HEAD stands for the commit that the steps before it made. */
  todo: string[];
  /** New messages, by the ID of the commit they replace the message of. */
  messages: Record<string, string>;
}

const PREPARED = 'gitplex-rebase';
/** Inside Git’s own rebase folder, so Git removes it when the rebase ends in any way. */
const ACTIVE = 'rebase-merge/gitplex';

/** Saves the instructions where the commands from `scriptEnvironment` find them. */
export async function prepareScript(repo: Repository, script: RebaseScript): Promise<void> {
  const folder = join(repo.gitDir, PREPARED);
  const needsHead = script.todo.some((line) => line.endsWith(' HEAD'));
  const head = needsHead ? await repo.resolve('HEAD') : null;
  if (needsHead && !head) throw new Error('HEAD commit was not found while preparing rebase.');
  await discardScript(repo);
  await mkdir(folder);
  await writeFile(join(folder, 'todo'), script.todo.map((line) => line.replace(/ HEAD$/, ` ${head}`)).join('\n') + '\n');
  for (const [oid, message] of Object.entries(script.messages)) {
    if (!isObjectId(oid)) throw new Error('Invalid commit ID in rebase messages.');
    await writeFile(join(folder, oid), message.trim() + '\n');
  }
}

/** Removes instructions that Git never picked up, because the rebase didn’t start. */
export async function discardScript(repo: Repository): Promise<void> {
  await rm(join(repo.gitDir, PREPARED), { recursive: true, force: true });
}

/** Whether the rebase in progress was started from here, and so has messages waiting. */
export function hasActiveScript(repo: Repository): Promise<boolean> {
  return access(join(repo.gitDir, ACTIVE)).then(
    () => true,
    () => false,
  );
}

/**
 * Makes Git take the instructions and messages from files. Git runs “editors” with its own shell on
 * every system, so this works on Windows too.
 */
export function scriptEnvironment(repo: Repository): Record<string, string> {
  const git = repo.gitDir.replaceAll('\\', '/');
  const prepared = shellQuote(`${git}/${PREPARED}`);
  const active = shellQuote(`${git}/${ACTIVE}`);
  const done = shellQuote(`${git}/rebase-merge/done`);
  return {
    GIT_SEQUENCE_EDITOR: `f() { rm -rf ${active} && cp ${prepared}/todo "$1" && mv ${prepared} ${active}; }; f`,
    // The last line that’s done says which commit Git wants a message for. Restrict `$last` strictly
    // to hex commit IDs so a crafted `done` file can never traverse out of `active`.
    GIT_EDITOR: `f() { last=; while read -r _ oid _; do last=$oid; done < ${done}; case "$last" in ''|*[!0-9a-fA-F]*) exit 0 ;; esac; if [ -f ${active}/"$last" ]; then cat ${active}/"$last" > "$1"; fi; }; f`,
    // Git removes lines that start with the comment character, and “#12” is a fine way to start one.
    // This one can’t be typed.
    ...(repo.supports(2, 31)
      ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.commentChar', GIT_CONFIG_VALUE_0: '\u0001' }
      : // How those versions pass on “git -c”.
        { GIT_CONFIG_PARAMETERS: "'core.commentChar=\u0001'" }),
  };
}

export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}
