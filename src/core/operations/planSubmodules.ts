import type { OperationRequest } from '../../shared/types';
import type { PlanContext } from './context';
import { addressProblem } from './planRemotes';
import { accept, countCommits, countFiles, type Planned, refuse, step, withPaths } from './planning';

/** Other repositories inside this one, which Git calls submodules. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

/** `git submodule` drops the setting that makes Git take names literally, so “[a]” would mean “a”. */
function exactly(path: string): string {
  return /[*?[\\]|^:/.test(path) ? `:(literal)${path}` : path;
}

const OWN_HISTORY = {
  available: false,
  note: 'Undo doesn’t reach into other repositories. Your own files don’t change.',
};

export function planUpdateSubmodules(request: Request<'updateSubmodules'>, { state, submodules }: PlanContext): Planned {
  const requested = new Set(request.paths);
  const chosen = submodules.filter(({ path }) => requested.has(path));
  if (chosen.length === 0) return refuse('That repository isn’t part of this project anymore.');
  const busy = chosen.find(({ inProgress }) => inProgress !== null);
  if (busy) return refuse(`A ${busy.inProgress} is in progress in “${busy.path}”.`, 'Open that folder and finish it first.');
  const edited = chosen.find(({ changes }) => changes > 0);
  if (edited) {
    return refuse(`“${edited.path}” has uncommitted changes.`, 'Open that folder and commit, stash or discard them first.');
  }
  const outdated = request.latest ? chosen : chosen.filter(({ status }) => status !== 'recorded');
  if (outdated.length === 0) return refuse('You already have the versions this project uses.');

  const paths = outdated.map(({ path }) => path);
  const moved = outdated.filter(({ addressChanged }) => addressChanged).map(({ path }) => exactly(path));
  const orphans = outdated.flatMap((module) => module.orphans.items);
  const total = outdated.reduce((sum, module) => sum + module.orphans.total, 0);
  const missing = outdated.every(({ status }) => status === 'missing');
  const what = outdated.length === 1 ? `“${paths[0]}”` : `${outdated.length} repositories`;
  const command = ['submodule', 'update', '--init', '--checkout', request.latest ? '--remote' : '--recursive', '--'];
  return accept({
    title: request.latest ? 'Get the newest version' : missing ? 'Download repositories' : 'Get the recorded version',
    summary: request.latest
      ? `Downloads the newest version of ${what}. It then shows up as a change, and committing that makes everyone use it.`
      : missing
        ? `Downloads ${what}, at the exact version this project asks for.`
        : `Takes ${what} to the exact version this project asks for.`,
    steps: [
      ...(moved.length > 0
        ? withPaths(['submodule', 'sync', '--recursive', '--'], moved, 'Switches to the new address, because the project changed it.')
        : []),
      // If the newest version can’t be found, a repository that was never checked out would look full of changes.
      ...(request.latest
        ? withPaths(
            ['submodule', 'update', '--init', '--checkout', '--'],
            outdated.filter(({ status }) => status === 'missing').map(({ path }) => exactly(path)),
            'Downloads what’s missing.',
          )
        : []),
      ...withPaths(
        command,
        paths.map(exactly),
        request.latest
          ? 'Downloads the newest commit of the branch it follows, and checks it out.'
          : 'Downloads what’s missing and checks out the recorded commit, also in repositories inside them.',
      ),
    ],
    risk: total > 0 ? 'caution' : 'safe',
    warnings: total > 0 ? [`You’ll leave behind ${countCommits(total)} there that no branch holds. Create a branch there to keep them.`] : [],
    ...(total > 0 ? { commits: { heading: 'Commits not on any branch', items: orphans, total } } : {}),
    ...(paths.length > 1 ? { files: { heading: 'Repositories', paths } } : {}),
    undo: OWN_HISTORY,
    confirmLabel: missing && !request.latest ? 'Download' : 'Get version',
    doneMessage: missing && !request.latest ? `Downloaded ${what}.` : `Updated ${what}.`,
    restorePoint: false,
    state,
  });
}

/** The folder Git would choose: the last part of the address. */
export function folderFromAddress(url: string): string {
  return url.replace(/[\\/]+$/, '').replace(/[\\/]?\.git$/, '').split(/[\\/:]/).at(-1) ?? '';
}

export function planAddSubmodule(request: Request<'addSubmodule'>, { state, submodules, newPath }: PlanContext): Planned {
  const url = request.url.trim();
  const wrong = addressProblem(url);
  if (wrong) return wrong;
  if (!state.head.oid) return refuse('Make your first commit before you add a repository.');
  const folder = submoduleFolder(request);
  if (!folder) return refuse('Enter a folder for it.');
  const problem = folderProblem(folder);
  if (problem) return refuse(problem);
  if (submodules.some(({ path }) => path === folder)) return refuse(`“${folder}” is already part of this project.`);
  if (newPath?.exists) return refuse(`There’s already something at “${folder}”.`, 'Choose another folder.');
  return accept({
    title: 'Add a repository inside this one',
    summary: `Downloads it into “${folder}” and remembers its exact version. Others get the same version with your next commit.`,
    steps: [
      step(['submodule', 'add', '--', url, folder], 'Downloads the repository and stages it together with its address.'),
    ],
    risk: 'safe',
    undo: { available: false, note: 'To take it back, remove it from the list.' },
    confirmLabel: 'Add repository',
    doneMessage: `Added “${folder}”. Commit it to share it with others.`,
    restorePoint: false,
    state,
  });
}

export function submoduleFolder({ url, folder }: { url: string; folder: string }): string {
  return folder.trim().replaceAll('\\', '/').replace(/^\.\/|\/+$/g, '') || folderFromAddress(url.trim());
}

export function folderProblem(folder: string): string | null {
  const parts = folder.split('/');
  if (/^([a-zA-Z]:|\/)/.test(folder) || parts.includes('..')) return 'Choose a folder inside this project.';
  if (parts.some((part) => part === '' || part === '.' || part.toLowerCase() === '.git' || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) {
    return 'That folder name doesn’t work.';
  }
  // eslint-disable-next-line no-control-regex
  if (/^-|[<>:"|?*\u0000-\u001f\x7f]/.test(folder)) return 'Folder names can’t start with a dash, or contain < > : " | ? or *.';
  return null;
}

export function planRemoveSubmodule(request: Request<'removeSubmodule'>, { state, submodules }: PlanContext): Planned {
  const module = submodules.find(({ path }) => path === request.path);
  if (!module) return refuse('That repository isn’t part of this project anymore.');
  const { path, status, changes, ignored, inProgress, orphans } = module;
  if (inProgress) return refuse(`A ${inProgress} is in progress in “${path}”.`, 'Open that folder and finish it first.');
  if (changes > 0) {
    return refuse(
      `“${path}” has uncommitted changes in ${changes === 1 ? '1 file' : `${changes} files`}.`,
      'Open that folder and commit, stash or discard them first.',
    );
  }
  if (state.unstaged.some((file) => file.path === '.gitmodules')) {
    return refuse('The list of repositories (.gitmodules) has changes that aren’t staged.', 'Stage or discard them first.');
  }
  const isNew = state.staged.some((file) => file.path === path && file.kind === 'added');
  // For Git, being new or at another version is a change too. There are no others, as checked above.
  const force = isNew || status === 'different' ? ['--force'] : [];
  return accept({
    title: 'Remove a repository from this project',
    summary: `Deletes the folder “${path}” and stages that. Commit it to remove it for everyone. The repository itself stays where you got it from.`,
    steps: [
      ...(status === 'missing'
        ? []
        : [step(['submodule', 'deinit', ...force, '--', exactly(path)], 'Empties the folder, and forgets its settings here.')]),
      step(['rm', '--quiet', ...force, '--', exactly(path)], 'Takes it out of the project, together with its address.'),
    ],
    risk: ignored.length > 0 ? 'danger' : 'caution',
    warnings: [
      ...(orphans.total > 0 ? [`${countCommits(orphans.total)} there ${orphans.total === 1 ? 'isn’t' : 'aren’t'} on any branch. Create a branch there and push it to keep them.`] : []),
      ...(ignored.length > 0 ? ['Files that Git ignores there get deleted too. Nothing can bring them back.'] : []),
    ],
    ...(orphans.total > 0 ? { commits: { heading: 'Commits not on any branch', ...orphans } } : {}),
    ...(ignored.length > 0 ? { files: { heading: `${countFiles(ignored)} that Git ignores`, paths: ignored } } : {}),
    undo: { available: true, note: 'Undo brings the entry back. Then download it again from the list.' },
    confirmLabel: 'Remove repository',
    label: `Remove the repository ${path}`,
    doneMessage: `Removed “${path}”.`,
    state,
  });
}
