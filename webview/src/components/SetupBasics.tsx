import { useId, useState } from 'react';
import type { Connection, DiskSpace, Identity, Preference, PreferenceName, Remote, Speed, SpeedName } from '../../../src/shared/types';
import { fileSize } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { Icon, IconButton } from './Icon';

/** The parts of the setup page that apply to every project. */

export function Who({ identity }: { identity: Identity }) {
  const { start, busy } = useOperations();
  const [nameId, emailId] = [useId(), useId()];
  const [name, setName] = useState(identity.name ?? '');
  const [email, setEmail] = useState(identity.email ?? '');
  const [everywhere, setEverywhere] = useState(!identity.own);
  const isComplete = name.trim() !== '' && email.trim() !== '';
  const isNew = name !== (identity.name ?? '') || email !== (identity.email ?? '') || everywhere === identity.own;
  return (
    <form
      className="setup-form"
      onSubmit={(event) => {
        event.preventDefault();
        void start({ type: 'setIdentity', name, email, everywhere });
      }}
    >
      {!(identity.name && identity.email) && (
        <p className="setup-problem">
          <Icon name="code:warning" />
          <span>Git doesn’t know who you are yet, and every commit needs a name and an email address.</span>
        </p>
      )}
      <div className="field">
        <label htmlFor={nameId}>Name</label>
        <input id={nameId} type="text" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={emailId}>Email</label>
        <input id={emailId} type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={everywhere} onChange={(event) => setEverywhere(event.target.checked)} />
        In all my projects
      </label>
      <div className="button-row">
        <button type="submit" className={isNew ? 'primary' : 'secondary'} disabled={busy || !isComplete || !isNew}>
          Save
        </button>
      </div>
    </form>
  );
}

export function Remotes({ remotes }: { remotes: Remote[] }) {
  const { start, busy, report } = useOperations();
  const client = useClient();
  const [testing, setTesting] = useState<string | null>(null);
  // By name and address, because a result says nothing about another address.
  const [results, setResults] = useState<ReadonlyMap<string, Connection>>(new Map());
  const keyOf = ({ name, url, pushUrl }: Remote) => [name, url, pushUrl].join(' ');
  const test = async (remote: Remote) => {
    setTesting(remote.name);
    const key = keyOf(remote);
    setResults((known) => new Map([...known].filter(([other]) => other !== key)));
    try {
      const result = await client.request('testConnection', { remote: remote.name });
      if (result) setResults((known) => new Map(known).set(key, result));
    } catch (error) {
      report(error);
    } finally {
      setTesting(null);
    }
  };
  return (
    <>
      {remotes.length === 0 ? (
        <p>This repository is only on your computer.</p>
      ) : (
        <ul className="setup-list" aria-label="Remotes">
          {remotes.map((remote) => {
            const { name, url, hasPassword, pushUrl } = remote;
            const result = results.get(keyOf(remote));
            return (
              <li key={name}>
                <div className="setup-item">
                  <strong>{name}</strong>
                  <span className="hint">{url || 'has no address'}</span>
                  {pushUrl && <span className="hint">Pushes go to {pushUrl}</span>}
                  {hasPassword && (
                    <span className="setup-problem">
                      <Icon name="code:warning" />
                      <span>A password is saved in this address, where others may read it.</span>
                    </span>
                  )}
                </div>
                <div className="button-row">
                  <button type="button" className="secondary" aria-label={`Test ${name}`} title="Checks that you can get commits from there and upload yours" disabled={testing !== null} onClick={() => void test(remote)}>
                    <Icon name="code:plug" />
                    Test
                  </button>
                  <IconButton
                    icon="code:edit"
                    label={`Change ${name}`}
                    disabled={busy}
                    onClick={() => void start({ type: 'editRemote', remote: name, name, url })}
                  />
                  <IconButton
                    icon="code:debug-disconnect"
                    label={`Disconnect from ${name}`}
                    disabled={busy}
                    onClick={() => void start({ type: 'removeRemote', remote: name })}
                  />
                </div>
                <div className="connection" role="status">
                  {testing === name ? <p className="hint">Testing the connection. If a window opens, sign in there.</p> : result && <ConnectionResult name={name} result={result} />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="button-row">
        <button
          type="button"
          className={remotes.length === 0 ? 'primary' : 'secondary'}
          disabled={busy}
          onClick={() => void start({ type: 'addRemote', name: remotes.length === 0 ? 'origin' : '', url: '' })}
        >
          <Icon name="code:add" />
          {remotes.length === 0 ? 'Connect to a remote' : 'Connect to another remote'}
        </button>
        {remotes.length === 1 && remotes[0]!.name !== 'upstream' && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            title="So that you can get what’s new there"
            onClick={() => void start({ type: 'addRemote', name: 'upstream', url: '' })}
          >
            <Icon name="code:repo-forked" />
            Connect the project this is a fork of
          </button>
        )}
      </div>
    </>
  );
}

function ConnectionResult({ name, result: { reads, pushes, problem, advice, details } }: { name: string; result: Connection }) {
  if (!problem) {
    return (
      <p className="connection-good">
        <Icon name="code:pass" />
        <span>{pushes ? `The connection to ${name} works. You can get commits and upload yours.` : `The connection to ${name} works. Make a commit to test uploading too.`}</span>
      </p>
    );
  }
  return (
    <>
      <p className="setup-problem">
        <Icon name="code:warning" />
        <span>
          {reads && 'You can get commits from there, but not upload yours. '}
          {problem}
        </span>
      </p>
      <ul className="advice">
        {advice.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ul>
      {details && (
        <details>
          <summary>What Git said</summary>
          <pre tabIndex={0} aria-label="What Git said">
            {details}
          </pre>
        </details>
      )}
    </>
  );
}

const PREFERENCE: Record<Exclude<PreferenceName, SpeedName>, { label: string; about: string }> = {
  rememberConflicts: {
    label: 'Remember how I resolve conflicts',
    about: 'Fills in the same answer when a conflict comes up again. Handy when you rebase often.',
  },
  showOriginal: {
    label: 'Show the original text in conflicts',
    about: 'Next to both changes, you also see what was there before.',
  },
  pruneBranches: {
    label: 'Forget branches that were deleted on the remote',
    about: 'Cleans them out of your list with every fetch.',
  },
  pushTags: {
    label: 'Push tags together with commits',
    about: 'Only tags that have a message. You can always push others one by one.',
  },
  longPaths: {
    label: 'Allow long file paths',
    about: 'Without this, Git on Windows stops at paths longer than 260 characters.',
  },
};

export function Preferences({ preferences }: { preferences: Preference[] }) {
  const { start, busy } = useOperations();
  return (
    <ul className="setup-list" aria-label="Preferences">
      {preferences.map(({ name, enabled }) => (
        <li key={name}>
          <PreferenceBox
            {...PREFERENCE[name as Exclude<PreferenceName, SpeedName>]}
            enabled={enabled}
            disabled={busy}
            onChange={(next) => void start({ type: 'setPreference', name, enabled: next })}
          />
        </li>
      ))}
    </ul>
  );
}

function PreferenceBox({
  label,
  about,
  enabled,
  disabled,
  onChange,
}: {
  label: string;
  about: string;
  enabled: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="setup-item preference">
      <input
        id={id}
        type="checkbox"
        aria-describedby={`${id}-about`}
        checked={enabled}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <label htmlFor={id}>{label}</label>
      <span id={`${id}-about`} className="hint">
        {about}
      </span>
    </div>
  );
}

const SPEED: Record<SpeedName, { label: string; about: string }> = {
  fileWatcher: { label: 'Watch for changed files', about: 'Git keeps a small program running that notices changes (core.fsmonitor).' },
  untrackedCache: { label: 'Remember folders without new files', about: 'Git skips folders where nothing was added (core.untrackedCache).' },
  commitGraph: { label: 'Index commits when fetching', about: 'Reading the history gets quicker (fetch.writeCommitGraph).' },
};

export function Speeds({ speed }: { speed: Speed[] }) {
  const { start, busy } = useOperations();
  return (
    <ul className="setup-list" aria-label="Faster in large projects">
      {speed.map(({ name, enabled, unavailable }) => (
        <li key={name}>
          <PreferenceBox
            label={SPEED[name].label}
            about={unavailable ?? SPEED[name].about}
            enabled={enabled}
            disabled={busy || unavailable !== undefined}
            onChange={(next) => void start({ type: 'setPreference', name, enabled: next })}
          />
        </li>
      ))}
    </ul>
  );
}

/** What Git remembers about solved conflicts, next to the setting for it. */
export function Memory({ count }: { count: number }) {
  const { start, busy } = useOperations();
  if (count === 0) return <p className="hint">No solutions to conflicts are remembered in this project.</p>;
  return (
    <>
      <p>
        Git remembers {count === 1 ? '1 solution' : `${count} solutions`} to conflicts in this project.
      </p>
      <div className="button-row">
        <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'forgetAllSolutions' })}>
          <Icon name="code:trash" />
          Forget them all
        </button>
      </div>
      <p className="hint">That can’t be undone.</p>
    </>
  );
}

export function LineEndings() {
  const { start, busy } = useOperations();
  return (
    <>
      <p>When Git shows every line of a file as changed although nobody touched it, this is usually why.</p>
      <div className="button-row">
        <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'fixLineEndings' })}>
          <Icon name="code:whitespace" />
          Fix line endings
        </button>
      </div>
      <p className="hint">You see which files change first, and commit the result yourself.</p>
    </>
  );
}

export function Backup({ hasCommits }: { hasCommits: boolean }) {
  const client = useClient();
  const { busy, report } = useOperations();
  return (
    <>
      <p>A backup has every branch and tag, with the whole history. It doesn’t have uncommitted changes, stashes, notes or settings.</p>
      <div className="button-row">
        <button type="button" className="secondary" disabled={busy || !hasCommits} onClick={() => void client.request('saveBackup', {}).catch(report)}>
          <Icon name="code:save" />
          Save a backup
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void client.request('openBackup', {}).catch(report)}>
          <Icon name="code:folder-opened" />
          Open a backup
        </button>
      </div>
      <p className="hint">Opening one creates a new project from it. This one stays as it is.</p>
    </>
  );
}

export function Space({ space: { history, ignored } }: { space: DiskSpace }) {
  const { start, busy } = useOperations();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  // Something chosen may be gone by now.
  const paths = ignored.filter((path) => chosen.has(path));
  const toggle = (path: string, yes: boolean) => {
    const next = new Set(paths);
    if (yes) next.add(path);
    else next.delete(path);
    setChosen(next);
  };
  return (
    <>
      <p>The history of this project takes {fileSize(history)}.</p>
      <div className="button-row">
        <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'optimize' })}>
          <Icon name="code:archive" />
          Tidy up the history
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'removeFromHistory', path: '', ignore: true })}>
          <Icon name="code:eraser" />
          Remove a file from it
        </button>
      </div>
      <p className="hint">Every copy of the project has all files that were ever committed. Remove one that’s too large, or that has a password in it.</p>
      {ignored.length === 0 ? (
        <p className="hint">There are no ignored files.</p>
      ) : (
        <>
          <p>
            Git ignores these files, such as build results, downloaded packages and private settings. Choose what you don’t need
            anymore. Deleting can’t be undone.
          </p>
          <ul className="folder-list" tabIndex={0} aria-label="Ignored files">
            {ignored.map((path) => (
              <li key={path}>
                <label className="checkbox">
                  <input type="checkbox" checked={chosen.has(path)} onChange={(event) => toggle(path, event.target.checked)} />
                  {path}
                </label>
              </li>
            ))}
          </ul>
          <div className="button-row">
            <button
              type="button"
              className="secondary"
              disabled={busy || paths.length === 0}
              onClick={() => void start({ type: 'deleteIgnored', paths })}
            >
              <Icon name="code:trash" />
              {paths.length === 0 ? 'Delete' : `Delete ${paths.length} of ${ignored.length}`}
            </button>
          </div>
        </>
      )}
    </>
  );
}
