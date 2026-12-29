import type { Identity, Preference, PreferenceName, Speed, SpeedName } from '../../shared/types';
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

export const PREFERENCES: Record<Exclude<PreferenceName, SpeedName>, { setting: string; isEnabled: (value: string) => boolean }> = {
  rememberConflicts: { setting: 'rerere.enabled', isEnabled: isOn },
  showOriginal: { setting: 'merge.conflictStyle', isEnabled: isOriginalShown },
  pruneBranches: { setting: 'fetch.prune', isEnabled: isOn },
  pushTags: { setting: 'push.followTags', isEnabled: isOn },
  longPaths: { setting: 'core.longPaths', isEnabled: isOn },
};

export function preferencesFrom({ all }: Settings, platform = process.platform): Preference[] {
  return (Object.keys(PREFERENCES) as (keyof typeof PREFERENCES)[])
    // Only Windows has a limit on the length of a path.
    .filter((name) => name !== 'longPaths' || platform === 'win32')
    .map((name) => {
      const { setting, isEnabled } = PREFERENCES[name];
      return { name, enabled: isEnabled(all.get(setting.toLowerCase()) ?? '') };
    });
}

export const SPEED: Record<SpeedName, string> = {
  fileWatcher: 'core.fsmonitor',
  untrackedCache: 'core.untrackedCache',
  commitGraph: 'fetch.writeCommitGraph',
};

export const isSpeed = (name: PreferenceName): name is SpeedName => Object.hasOwn(SPEED, name);

/** Why the file watcher can’t be switched here, or null. `value` is what core.fsmonitor says now. */
export function watcherUnavailable(value: string | undefined, version: readonly number[], platform: NodeJS.Platform): string | null {
  // Anything but yes or no names another program that watches the files.
  if (value !== undefined && !/^(true|false|yes|no|on|off|0|1)?$/i.test(value)) {
    return 'This project already uses another file watcher (core.fsmonitor), so GitPlex leaves it as it is.';
  }
  if (platform !== 'win32' && platform !== 'darwin') return 'Git only has its own file watcher on Windows and Mac.';
  return hasWatcher(version, platform) ? null : 'This needs Git 2.37 or newer.';
}

export function hasWatcher([major = 0, minor = 0]: readonly number[], platform: NodeJS.Platform): boolean {
  return (platform === 'win32' || platform === 'darwin') && (major > 2 || (major === 2 && minor >= 37));
}

export function speedFrom({ all }: Settings, version: readonly number[], platform = process.platform): Speed[] {
  return (Object.keys(SPEED) as SpeedName[]).map((name) => {
    const value = all.get(SPEED[name].toLowerCase());
    const unavailable = name === 'fileWatcher' ? watcherUnavailable(value, version, platform) : null;
    return { name, enabled: isOn(value ?? ''), ...(unavailable ? { unavailable } : {}) };
  });
}
