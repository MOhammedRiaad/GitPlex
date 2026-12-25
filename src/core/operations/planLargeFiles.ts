import type { LargeFiles } from '../../shared/types';
import type { PlanContext } from './context';
import { accept, countFiles, type Planned, type PlannedOperation, refuse, step, UNDO_YES } from './planning';

/** Git LFS, which keeps large files outside the history. */

const INSTALL = 'Git LFS isn’t installed on this computer.';
const WHERE = 'Get it from git-lfs.com, then try again.';

function problemWith(lfs: LargeFiles | null): Planned | null {
  if (!lfs?.version) return refuse(INSTALL, WHERE);
  if (lfs.uploads === 'blocked') {
    return refuse(
      'Another check already runs before each push, and Git LFS needs that place to upload large files.',
      'Add the line “git lfs pre-push "$@"” to it, under Checks.',
    );
  }
  return null;
}

function setUp(lfs: LargeFiles): PlannedOperation['plan']['steps'] {
  return lfs.uploads === 'ready'
    ? []
    : [step(['lfs', 'install', '--local'], 'Sets up Git LFS in this repository, so that pushes upload large files.')];
}

export function planTrackLargeFiles(request: { pattern: string }, { state, largeFiles, matching }: PlanContext): Planned {
  const problem = problemWith(largeFiles);
  if (problem) return problem;
  const lfs = largeFiles!;
  const pattern = request.pattern.trim().replace(/^\.\//, '');
  if (!pattern) return refuse('Enter which files to store.', 'For example *.psd for all Photoshop files.');
  if (/[\\"\n\r]/.test(pattern) || /^[-!#]/.test(pattern)) return refuse('That isn’t a pattern Git LFS understands.');
  if (/^[*./]+$/.test(pattern) || /(^|\/)\.git(attributes|ignore|modules)$/.test(pattern)) {
    return refuse('That would also store files that Git needs itself.', 'Name a kind of file, such as *.psd.');
  }
  if (lfs.patterns.includes(pattern)) return refuse(`Git LFS already stores ${pattern}.`);
  if (state.unstaged.some((file) => file.path === '.gitattributes')) {
    return refuse('The file .gitattributes has changes that aren’t staged.', 'Stage or discard them first, so that they don’t get mixed.');
  }
  const converts =
    matching.length > 0
      ? ` ${countFiles(matching)} that you already committed ${matching.length === 1 ? 'shows' : 'show'} up as changed, and the next commit moves ${matching.length === 1 ? 'it' : 'them'} there too.`
      : '';
  return accept({
    title: 'Store large files with Git LFS',
    summary: `From now on, Git LFS keeps the content of ${pattern} files, and the history only gets small placeholders.${converts}`,
    steps: [
      ...setUp(lfs),
      step(['lfs', 'track', '--', pattern], 'Adds the pattern to .gitattributes, which others get with your next commit.'),
      step(['add', '--', '.gitattributes'], 'Stages that file.'),
    ],
    risk: 'safe',
    warnings: ['Everyone who works on this project needs Git LFS, and the server has to support it. GitHub, GitLab and Bitbucket do.'],
    ...(matching.length > 0 ? { files: { heading: 'Files that move to Git LFS', paths: matching } } : {}),
    undo: UNDO_YES,
    confirmLabel: 'Store with Git LFS',
    label: `Store ${pattern} with Git LFS`,
    doneMessage: `Git LFS stores ${pattern} files now. Commit .gitattributes to share that.`,
    state,
  });
}

export function planUntrackLargeFiles(request: { pattern: string }, { state, largeFiles }: PlanContext): Planned {
  if (!largeFiles?.version) return refuse(INSTALL, WHERE);
  const { pattern } = request;
  if (!largeFiles.patterns.includes(pattern)) return refuse(`Git LFS doesn’t store ${pattern}.`);
  if (/[\\]|^-/.test(pattern)) return refuse('Git LFS can’t remove this pattern.', 'Delete its line in the file .gitattributes.');
  if (state.unstaged.some((file) => file.path === '.gitattributes')) {
    return refuse('The file .gitattributes has changes that aren’t staged.', 'Stage or discard them first, so that they don’t get mixed.');
  }
  return accept({
    title: 'Stop storing files with Git LFS',
    summary: `New versions of ${pattern} files go into the normal history again. Versions that Git LFS already has stay there.`,
    steps: [
      step(['lfs', 'untrack', pattern], 'Removes the pattern from .gitattributes.'),
      step(['add', '--', '.gitattributes'], 'Stages that file.'),
    ],
    risk: 'caution',
    warnings: ['Large files in the normal history make every copy of the project bigger, also after you delete them.'],
    undo: UNDO_YES,
    confirmLabel: 'Stop storing them',
    label: `Stop storing ${pattern} with Git LFS`,
    doneMessage: `Git LFS doesn’t store new ${pattern} files anymore.`,
    state,
  });
}

export function planDownloadLargeFiles({ state, largeFiles }: PlanContext): Planned {
  const problem = problemWith(largeFiles);
  if (problem) return problem;
  const lfs = largeFiles!;
  if (lfs.placeholders === 0 && lfs.uploads === 'ready') return refuse('All large files are already here.');
  return accept({
    title: lfs.placeholders > 0 ? 'Download large files' : 'Set up Git LFS',
    summary:
      lfs.placeholders > 0
        ? `Downloads ${countFiles(Array(lfs.placeholders))} and puts ${lfs.placeholders === 1 ? 'it' : 'them'} in the place of the placeholders.`
        : 'Makes pushes from this repository upload large files too.',
    steps: [
      ...setUp(lfs),
      ...(lfs.placeholders > 0 ? [step(['lfs', 'pull'], 'Downloads the content of the large files in this version.')] : []),
    ],
    risk: 'safe',
    undo: { available: false, note: 'This only fills in what’s missing.' },
    confirmLabel: lfs.placeholders > 0 ? 'Download' : 'Set up',
    doneMessage: lfs.placeholders > 0 ? 'Downloaded the large files.' : 'Git LFS is ready.',
    restorePoint: false,
    state,
  });
}
