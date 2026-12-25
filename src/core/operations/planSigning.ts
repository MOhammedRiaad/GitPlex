import type { KeyFormat } from '../../shared/types';
import type { PlanContext } from './context';
import { accept, type Planned, refuse, step } from './planning';

/** Signing commits, so that others can check who made them. */

const UNDO = { available: false, note: 'You can change this again at any time.' };

export function planStartSigning(
  request: { format: KeyFormat; key: string; everywhere: boolean },
  { state, signing }: PlanContext,
): Planned {
  // Only keys that were found here, because a setting like this can also make Git run a program.
  const key = signing?.keys.find((candidate) => candidate.key === request.key && candidate.format === request.format);
  if (!signing || !key) return refuse('That key isn’t on this computer anymore.', 'Choose another one.');
  const { everywhere, format } = request;
  const scope = everywhere ? '--global' : '--local';
  const set = (name: string, value: string, explanation: string) => step(['config', scope, name, value], explanation);
  const trial = ['-c', `gpg.format=${format}`, '-c', `user.signingKey=${key.key}`, 'commit-tree', '-S', '-m', 'Signing test'];
  return accept({
    title: 'Sign your commits',
    summary: `Signs new commits ${everywhere ? 'in all your projects' : 'in this project'} with “${key.label}”, so that others can check they’re from you. For “Verified” on GitHub or GitLab, add the public key to your account there.`,
    steps: [
      ...(state.head.oid
        ? [step([...trial, 'HEAD^{tree}'], 'Tries the key on something that’s thrown away. If it doesn’t work, nothing changes.')]
        : []),
      set('gpg.format', format, format === 'ssh' ? 'Signs with an SSH key.' : 'Signs with a GPG key.'),
      set('user.signingKey', key.key, 'Chooses the key.'),
      set('commit.gpgSign', 'true', 'Signs every new commit.'),
      ...(everywhere
        ? signing.local.map((name) =>
            step(['config', '--local', '--unset-all', name], 'Removes this project’s own setting, which would win.'),
          )
        : []),
    ],
    risk: 'safe',
    undo: UNDO,
    confirmLabel: 'Sign commits',
    doneMessage: 'New commits get signed now.',
    restorePoint: false,
    state,
  });
}

export function planStopSigning({ state, signing }: PlanContext): Planned {
  if (!signing?.enabled) return refuse('Commits aren’t signed in this project.');
  return accept({
    title: 'Stop signing commits',
    summary: 'New commits in this project aren’t signed anymore. Those you already made stay signed.',
    steps: [step(['config', '--local', 'commit.gpgSign', 'false'], 'Turns it off for this project only.')],
    risk: 'routine',
    undo: UNDO,
    confirmLabel: 'Stop signing',
    doneMessage: 'New commits in this project aren’t signed anymore.',
    restorePoint: false,
    state,
  });
}
