import type { OperationRequest, PreferenceName, SpeedName } from '../../shared/types';
import { versionAtLeast } from '../git/parsers';
import { isSpeed, PREFERENCES, SPEED, watcherUnavailable } from '../git/settings';
import type { PlanContext } from './context';
import { identityProblem } from '../../shared/people';
import { accept, countFiles, type Planned, refuse, step, UNDO_NOT_NEEDED, withPaths } from './planning';

/** Who you are, how Git behaves, and cleaning up. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

const CHANGE_AGAIN = { available: false, note: 'You can change this again at any time.' };

export function planSetIdentity(request: Request<'setIdentity'>, { state, identity, ownSettings }: PlanContext): Planned {
  const name = request.name.trim();
  const email = request.email.trim();
  const { everywhere } = request;
  if (!name) return refuse('Enter your name.');
  if (!email) return refuse('Enter your email address.');
  const problem = identityProblem(name, email);
  if (problem) return refuse(problem);
  const overrides = everywhere ? ['user.name', 'user.email'].filter((setting) => ownSettings.has(setting)) : [];
  const isSame = identity?.name === name && identity.email === email;
  if (isSame && overrides.length === 0 && everywhere !== identity.own) return refuse('That’s what Git uses already.');
  const scope = everywhere ? '--global' : '--local';
  return accept({
    title: 'Your name and email',
    summary: `New commits ${everywhere ? 'in all your projects' : 'in this project'} say they’re from ${name} <${email}>. Everyone who gets your commits can see both.`,
    steps: [
      step(['config', scope, 'user.name', name], 'Saves your name.'),
      step(['config', scope, 'user.email', email], 'Saves your email address.'),
      ...overrides.map((setting) =>
        step(['config', '--local', '--unset-all', setting], 'Removes this project’s own setting, which would win.'),
      ),
    ],
    risk: 'safe',
    undo: CHANGE_AGAIN,
    confirmLabel: 'Save',
    doneMessage: `Your commits are from ${name} now.`,
    restorePoint: false,
    state,
  });
}

const SPEED_EFFECTS: Record<SpeedName, { on: string; off: string }> = {
  fileWatcher: {
    on: 'Git keeps a small program running that notices which files changed, so that it doesn’t have to look at all of them.',
    off: 'Git looks at all files again to find the changed ones.',
  },
  untrackedCache: {
    on: 'Git remembers which folders have no new files, so that it can skip them.',
    off: 'Git searches every folder for new files again.',
  },
  commitGraph: {
    on: 'Fetching also writes an index of the commits, which makes reading the history faster.',
    off: 'Fetching no longer updates the index of the commits.',
  },
};

/** For this project alone: these help large projects, and can get in the way elsewhere. */
function planSpeed(name: SpeedName, enabled: boolean, { state, gitVersion, platform, fsmonitor }: PlanContext): Planned {
  if (name === 'fileWatcher') {
    const unavailable = watcherUnavailable(fsmonitor, gitVersion, platform);
    if (unavailable) return refuse(unavailable);
  }
  const effect = SPEED_EFFECTS[name][enabled ? 'on' : 'off'];
  // Each folder that has the project open has a watcher of its own.
  const others =
    name === 'fileWatcher' && !enabled ? state.worktrees.filter((worktree) => !worktree.current && !worktree.missing) : [];
  return accept({
    title: 'Change how Git works',
    summary: `${effect} This applies to this project only.`,
    steps: [
      step(['config', '--local', SPEED[name], String(enabled)], 'Saves the setting for this project.'),
      ...(name === 'fileWatcher' && !enabled
        ? [
            step(['fsmonitor--daemon', 'stop'], 'Stops the program that watches the files.'),
            ...others.map(({ path }) => step(['-C', path, 'fsmonitor--daemon', 'stop'], 'Stops the one for another folder of this project.')),
          ]
        : []),
    ],
    risk: 'routine',
    undo: CHANGE_AGAIN,
    confirmLabel: 'Save',
    doneMessage: effect,
    restorePoint: false,
    state,
  });
}

const EFFECTS: Record<Exclude<PreferenceName, SpeedName>, { on: string; off: string }> = {
  rememberConflicts: {
    on: 'Git remembers how you resolve conflicts, and does it by itself when the same one comes up again.',
    off: 'Git asks you again when the same conflict comes up.',
  },
  showOriginal: {
    on: 'Conflicts also show the text from before both changes.',
    off: 'Conflicts only show the two changed versions.',
  },
  pruneBranches: {
    on: 'Fetching also forgets branches that were deleted on the remote.',
    off: 'Branches that were deleted on the remote stay in your list.',
  },
  pushTags: {
    on: 'Pushing commits also uploads the tags on them, if they have a message.',
    off: 'Tags are only uploaded when you push them.',
  },
  longPaths: {
    on: 'Git can create files whose path is longer than 260 characters.',
    off: 'Git stops at paths that are longer than 260 characters.',
  },
};

export function planSetPreference(request: Request<'setPreference'>, context: PlanContext): Planned {
  const { state, ownSettings, gitVersion } = context;
  const { name, enabled } = request;
  if (isSpeed(name)) return planSpeed(name, enabled, context);
  const { setting } = PREFERENCES[name];
  // The newer style leaves out what both sides have in common.
  const styles = { on: versionAtLeast(gitVersion, 2, 35) ? 'zdiff3' : 'diff3', off: 'merge' };
  const value = name === 'showOriginal' ? styles[enabled ? 'on' : 'off'] : String(enabled);
  const effect = EFFECTS[name][enabled ? 'on' : 'off'];
  return accept({
    title: 'Change how Git works',
    summary: `${effect} This applies to all your projects.`,
    steps: [
      step(['config', '--global', setting, value], 'Saves the setting for all your projects.'),
      ...(ownSettings.has(setting.toLowerCase())
        ? [step(['config', '--local', '--unset-all', setting], 'Removes this project’s own setting, which would win.')]
        : []),
    ],
    risk: 'routine',
    undo: CHANGE_AGAIN,
    confirmLabel: 'Save',
    doneMessage: effect,
    restorePoint: false,
    state,
  });
}

export function planOptimize({ state }: PlanContext): Planned {
  return accept({
    title: 'Tidy up the history',
    summary: 'Packs the history so that it takes less space and Git works faster. Your files, branches and undo steps stay.',
    steps: [
      step(['gc', '--quiet'], 'Compresses the history, and drops leftovers that nothing has used for at least two weeks.'),
    ],
    risk: 'safe',
    undo: UNDO_NOT_NEEDED,
    confirmLabel: 'Tidy up',
    doneMessage: 'Tidied up the history.',
    restorePoint: false,
    state,
  });
}

export function planDeleteIgnored(request: Request<'deleteIgnored'>, { state, ignored }: PlanContext): Planned {
  const requested = new Set(request.paths);
  if (requested.size === 0) return refuse('Choose at least one file to delete.');
  const chosen = ignored.filter(({ path }) => requested.has(path));
  // Without this, someone could agree to less than the list they saw.
  if (chosen.length < requested.size) return refuse('Some of these files are gone, or Git doesn’t ignore them anymore.', 'Choose again.');
  const repository = chosen.find(({ isRepository }) => isRepository);
  if (repository) {
    return refuse(`“${repository.path}” is a repository of its own.`, 'Delete that folder yourself if you don’t need it.');
  }
  const paths = chosen.map(({ path }) => path);
  const folders = paths.filter((path) => path.endsWith('/')).length;
  const count = [
    folders > 0 && (folders === 1 ? '1 folder' : `${folders} folders`),
    folders < paths.length && countFiles(paths.filter((path) => !path.endsWith('/'))),
  ].filter(Boolean).join(' and ');
  return accept({
    title: 'Delete ignored files',
    summary: `Deletes ${count} for good. That can’t be undone, so only choose what you can create or download again.`,
    steps: withPaths(
      ['clean', '--force', '-d', '-X', '--'],
      paths,
      'Deletes these files, and only what Git ignores. Repositories inside these folders stay.',
    ),
    risk: 'danger',
    files: { heading: 'What gets deleted', paths },
    undo: { available: false, note: 'Undo can’t bring back ignored files.' },
    confirmLabel: `Delete ${count}`,
    doneMessage: `Deleted ${count}.`,
    restorePoint: false,
    state,
  });
}
