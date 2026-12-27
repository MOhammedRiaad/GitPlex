import { join } from 'node:path';
import type { OperationRequest, RepoState, ShownFolders, Signing } from '../../shared/types';
import { ignoredInHidden, projectFolders, readFolders, withoutNested } from '../git/folders';
import { readHookContent, readHooks } from '../git/hooks';
import { isNotesRef, notesRef, readNote } from '../git/notes';
import { hugeFiles, readLargeFiles } from '../git/largeFiles';
import type { Repository } from '../git/repository';
import { readSettled, rememberedIds } from '../git/rerere';
import { readSigning, SIGNING_SETTINGS } from '../git/signing';
import { readRemotes } from '../git/remotes';
import { identityFrom, readSettings } from '../git/settings';
import { readSubmodules } from '../git/submodules';
import { exists } from '../git/worktrees';
import type { PlanContext } from './context';
import { folderProblem, submoduleFolder } from './planSubmodules';

export interface FolderChoice extends ShownFolders {
  /** Every folder in the project. */
  all: string[];
  /** Ignored files that would disappear. */
  ignored: string[];
}

export interface SigningFacts extends Signing {
  /** Settings that this project has on its own. */
  local: string[];
}

/** Facts for actions on the setup page, and about files that are too large. */
export async function setupContext(repo: Repository, state: RepoState, request: OperationRequest): Promise<Partial<PlanContext>> {
  switch (request.type) {
    case 'stage':
      return { huge: await hugeFiles(repo, request.paths) };
    case 'commit':
      return request.all ? { huge: await hugeFiles(repo, state.unstaged.map((file) => file.path)) } : {};
    case 'updateSubmodules':
    case 'removeSubmodule':
      return { submodules: await readSubmodules(repo) };
    case 'addSubmodule': {
      const folder = submoduleFolder(request);
      const safe = folder !== '' && folderProblem(folder) === null;
      const [submodules, taken] = await Promise.all([
        readSubmodules(repo),
        safe ? exists(join(repo.root, folder)) : Promise.resolve(false),
      ]);
      return { submodules, newPath: { exists: taken } };
    }
    case 'showFolders': {
      const all = await projectFolders(repo);
      const [folders, ignored] = await Promise.all([readFolders(repo, all), repo.ignored()]);
      return { folders: { ...folders, all, ignored: ignoredInHidden(ignored, withoutNested(request.folders), new Set(all)) } };
    }
    case 'trackLargeFiles': {
      const [largeFiles, matching] = await Promise.all([readLargeFiles(repo), matchingFiles(repo, request.pattern)]);
      return { largeFiles, matching };
    }
    case 'untrackLargeFiles':
    case 'downloadLargeFiles':
      return { largeFiles: await readLargeFiles(repo) };
    case 'addHook':
      return { hooks: await readHooks(repo) };
    case 'toggleHook': {
      const hooks = await readHooks(repo);
      const hookContent = request.enabled && !hooks.shared ? await readHookContent(hooks.folder, request.name) : null;
      return { hooks, hookContent };
    }
    case 'startSigning':
    case 'stopSigning': {
      const [own, signing] = await Promise.all([
        Promise.all(SIGNING_SETTINGS.map((name) => repo.setting(name, '--local'))),
        readSigning(repo),
      ]);
      return { signing: { ...signing, local: SIGNING_SETTINGS.filter((_, index) => own[index] !== null) } };
    }
    case 'setNote':
    case 'pushNotes':
    case 'getNotes': {
      const ref = await notesRef(repo);
      const usable = isNotesRef(ref);
      const [{ note }, any] = await Promise.all([
        usable && request.type === 'setNote' ? readNote(repo, request.commit) : Promise.resolve({ note: undefined }),
        usable ? repo.resolve(ref) : null,
      ]);
      return { notes: { ref, note: note ?? null, any: any !== null } };
    }
    case 'forgetSolution': {
      const [settled] = await readSettled(repo, state.conflicted.filter((file) => file.path === request.path));
      return { settled: settled ?? null };
    }
    case 'forgetAllSolutions':
      return { remembered: (await rememberedIds(repo)).size };
    case 'renameTag':
      return { tagFacts: await readTag(repo, request.tag) };
    case 'createTag':
      return { signsTags: (await repo.setting('tag.gpgSign', '--type=bool')) === 'true' };
    case 'getPullRequest':
    case 'editRemote':
    case 'removeRemote':
      return { remotes: await readRemotes(repo) };
    case 'setIdentity':
    case 'setPreference': {
      const settings = await readSettings(repo);
      return { identity: identityFrom(settings), ownSettings: new Set(settings.own.keys()), fsmonitor: settings.all.get('core.fsmonitor') };
    }
    case 'deleteIgnored': {
      const paths = await repo.ignored();
      return {
        ignored: await Promise.all(
          paths.map(async (path) => ({ path, isRepository: path.endsWith('/') && (await exists(join(repo.root, path, '.git'))) })),
        ),
      };
    }
    default:
      return {};
  }
}

/** Committed files that a pattern in .gitattributes would match. */
async function matchingFiles(repo: Repository, text: string): Promise<string[]> {
  const pattern = text.trim().replace(/^\.?\//, '');
  if (!pattern || /[\n\0]/.test(pattern)) return [];
  // Without a slash, such a pattern matches in every folder.
  const glob = pattern.includes('/') ? pattern : `**/${pattern}`;
  const { stdout, code } = await repo.read(['ls-files', '-z', '--', `:(glob)${glob}`], { okCodes: [0, 128] });
  return code === 0 ? stdout.split('\0').filter(Boolean) : [];
}

async function readTag(repo: Repository, tag: string): Promise<PlanContext['tagFacts']> {
  const { stdout } = await repo.read(['for-each-ref', '--format=%(objectname) %(objecttype) %(refname)', 'refs/tags']);
  const tags = stdout.split('\n').flatMap((line) => {
    const [, oid, type, name] = /^(\S+) (\S+) refs\/tags\/(.+)$/.exec(line) ?? [];
    return name ? [{ oid: oid!, type, name }] : [];
  });
  const found = tags.find((each) => each.name === tag);
  if (!found) return null;
  const object = found.type === 'tag' ? await repo.readBuffer(['cat-file', 'tag', found.oid]) : null;
  return { oid: found.oid, object, names: tags.map((each) => each.name) };
}
