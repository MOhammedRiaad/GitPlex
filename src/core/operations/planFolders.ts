import type { OperationRequest } from '../../shared/types';
import { folderOf, isShown, withoutNested } from '../git/folders';
import type { PlanContext } from './context';
import { accept, countFiles, type Planned, refuse, step } from './planning';

/** Showing only some folders of a project, which Git calls a sparse checkout. */

const MAX_FOLDERS = 200;

export function planShowFolders(request: Extract<OperationRequest, { type: 'showFolders' }>, context: PlanContext): Planned {
  const { state, folders, gitVersion } = context;
  if (!folders) return refuse('There are no folders in this project yet.');
  if (folders.ownPatterns) {
    return refuse('This project uses patterns that someone wrote by hand.', 'Show all folders first, and then choose some.');
  }
  const known = new Set([...folders.all, ...folders.chosen]);
  const chosen = withoutNested(request.folders.filter((folder) => known.has(folder)));
  if (chosen.length === 0) return refuse('Choose at least one folder.');
  if (chosen.length > MAX_FOLDERS) return refuse(`Choose ${MAX_FOLDERS} folders or fewer.`);
  if (folders.active && chosen.join('\0') === withoutNested(folders.chosen).join('\0')) {
    return refuse('These folders are already the ones you see.');
  }
  const { ignored } = folders;
  const staying = state.unstaged.filter((file) => !isShown(folderOf(file.path), chosen)).map((file) => file.path);
  const together = gitVersion[0] > 2 || gitVersion[1] >= 35;
  return accept({
    title: 'Show only some folders',
    summary: `Keeps ${chosen.length === 1 ? `“${chosen[0]}”` : `${chosen.length} folders`} and the files at the top of the project on your disk, and hides the rest. The project itself doesn’t change, and nobody else notices.`,
    steps: [
      ...(together || folders.active ? [] : [step(['sparse-checkout', 'init', '--cone'], 'Turns on hiding folders.')]),
      step(
        ['sparse-checkout', 'set', ...(together ? ['--cone'] : []), ...chosen],
        'Takes the other folders off your disk. Git still has every file.',
      ),
    ],
    risk: ignored.length > 0 ? 'danger' : 'safe',
    warnings: [
      ...(ignored.length > 0
        ? ['Files that Git ignores, such as local settings, get deleted with the hidden folders. Nothing can bring them back.']
        : []),
      ...(staying.length > 0
        ? [`You changed ${countFiles(staying)} in folders you’re about to hide. ${staying.length === 1 ? 'It stays' : 'They stay'} on your disk.`]
        : []),
    ],
    ...(ignored.length > 0 ? { files: { heading: 'Ignored files that get deleted', paths: ignored } } : {}),
    undo: { available: false, note: 'You can show all folders again at any time.' },
    confirmLabel: 'Show only these',
    doneMessage: 'Only the folders you chose are on your disk now.',
    restorePoint: false,
    state,
  });
}

export function planShowAllFolders({ state }: PlanContext): Planned {
  if (!state.sparse) return refuse('All folders are already on your disk.');
  return accept({
    title: 'Show all folders',
    summary: 'Puts every folder of the project back on your disk.',
    steps: [step(['sparse-checkout', 'disable'], 'Checks out the files that were hidden.')],
    risk: 'safe',
    undo: { available: false, note: 'You can choose folders again at any time.' },
    confirmLabel: 'Show all folders',
    doneMessage: 'All folders are on your disk.',
    restorePoint: false,
    state,
  });
}
