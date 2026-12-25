import type { Identity, Preference, PreferenceName } from '../../shared/types';
import type { Repository } from './repository';

/** Git’s own settings: who you are, and a few that make daily work easier. */

export interface Settings {
  /** What counts here, from every file that Git reads. Names are in lower case. */
  all: ReadonlyMap<string, string>;
  /** Only what this project sets on its own. */
  own: ReadonlyMap<string, string>;
}

export async function readSettings(repo: Repository): Promise<Settings> {
  const [all, own] = await Promise.all([
    repo.read(['config', '--list', '-z']),
    repo.read(['config', '--local', '--list', '-z']),
  ]);
  return { all: parseSettings(all.stdout), own: parseSettings(own.stdout) };
}

/** Parses `git config --list -z`. The last value of a name is the one that counts. */
export function parseSettings(output: string): Map<string, string> {
  const settings = new Map<string, string>();
  for (const entry of output.split('\0')) {
    if (entry === '') continue;
    const newline = entry.indexOf('\n');
    // A name without a value means yes.
    settings.set(newline === -1 ? entry : entry.slice(0, newline), newline === -1 ? 'true' : entry.slice(newline + 1));
  }
  return settings;
}

export function identityFrom({ all, own }: Settings): Identity {
  return {
    name: all.get('user.name') || null,
    email: all.get('user.email') || null,
    own: own.has('user.name') || own.has('user.email'),
  };
}

const isOn = (value: string) => /^(true|yes|on|[1-9]\d*)$/i.test(value);
const isOriginalShown = (value: string) => /^z?diff3$/.test(value);

export const PREFERENCES: Record<PreferenceName, { setting: string; isEnabled: (value: string) => boolean }> = {
  rememberConflicts: { setting: 'rerere.enabled', isEnabled: isOn },
  showOriginal: { setting: 'merge.conflictStyle', isEnabled: isOriginalShown },
  pruneBranches: { setting: 'fetch.prune', isEnabled: isOn },
  pushTags: { setting: 'push.followTags', isEnabled: isOn },
  longPaths: { setting: 'core.longPaths', isEnabled: isOn },
};

export function preferencesFrom({ all }: Settings, platform = process.platform): Preference[] {
  return (Object.keys(PREFERENCES) as PreferenceName[])
    // Only Windows has a limit on the length of a path.
    .filter((name) => name !== 'longPaths' || platform === 'win32')
    .map((name) => {
      const { setting, isEnabled } = PREFERENCES[name];
      return { name, enabled: isEnabled(all.get(setting.toLowerCase()) ?? '') };
    });
}
