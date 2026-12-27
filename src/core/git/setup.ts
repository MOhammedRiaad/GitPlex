import type { ProjectSetup, Section, Submodule } from '../../shared/types';
import { readFolders } from './folders';
import { readHooks } from './hooks';
import { readLargeFiles } from './largeFiles';
import type { Repository } from './repository';
import { readRemotes } from './remotes';
import { rememberedIds } from './rerere';
import { identityFrom, preferencesFrom, readSettings, speedFrom } from './settings';
import { readSigning } from './signing';
import { readSpace } from './space';
import { readSubmodules } from './submodules';

/** Everything on the setup page. It’s only read while that page is open. */
export async function readSetup(repo: Repository): Promise<ProjectSetup> {
  const settings = readSettings(repo);
  const hooksPromise = readHooks(repo);
  const [identity, remotes, submodules, folders, largeFiles, hooks, signing, preferences, speed, memory, space] = await Promise.all([
    section(settings.then(identityFrom)),
    section(readRemotes(repo)),
    section(readSubmodules(repo).then((all) => all.map(toSubmodule))),
    section(readFolders(repo)),
    section(readLargeFiles(repo, hooksPromise)),
    section(hooksPromise),
    section(readSigning(repo)),
    section(settings.then((all) => preferencesFrom(all))),
    section(settings.then((all) => speedFrom(all, repo.gitVersion))),
    section(rememberedIds(repo).then((ids) => ids.size)),
    section(readSpace(repo)),
  ]);
  return { identity, remotes, submodules, folders, largeFiles, hooks, signing, preferences, speed, memory, space };
}

function toSubmodule({ path, url, status, branch, changes }: Submodule): Submodule {
  return { path, url, status, branch, changes };
}

function section<T>(work: Promise<T>): Promise<Section<T>> {
  return work.then(
    (value) => ({ ok: true, value }),
    (error: Error) => ({ ok: false, problem: error.message }),
  );
}
