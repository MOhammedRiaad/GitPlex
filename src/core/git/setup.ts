import type { ProjectSetup, Section, Submodule } from '../../shared/types';
import { readFolders } from './folders';
import { readHooks } from './hooks';
import { readLargeFiles } from './largeFiles';
import type { Repository } from './repository';
import { readSigning } from './signing';
import { readSubmodules } from './submodules';

/** Everything on the setup page. It’s only read while that page is open. */
export async function readSetup(repo: Repository): Promise<ProjectSetup> {
  const [submodules, folders, largeFiles, hooks, signing] = await Promise.all([
    section(readSubmodules(repo).then((all) => all.map(toSubmodule))),
    section(readFolders(repo)),
    section(readLargeFiles(repo)),
    section(readHooks(repo)),
    section(readSigning(repo)),
  ]);
  return { submodules, folders, largeFiles, hooks, signing };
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
