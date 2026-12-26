import { useId, useState } from 'react';
import type { DiskSpace, Identity, Preference, PreferenceName, Remote } from '../../../src/shared/types';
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
  const { start, busy } = useOperations();
  return (
    <>
      {remotes.length === 0 ? (
        <p>This repository is only on your computer.</p>
      ) : (
        <ul className="setup-list" aria-label="Remotes">
          {remotes.map(({ name, url, hasPassword, pushUrl }) => (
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
            </li>
          ))}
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
      </div>
    </>
  );
}

const PREFERENCE: Record<PreferenceName, { label: string; about: string }> = {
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
            {...PREFERENCE[name]}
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
      <p>A backup has every branch and tag, with the whole history. It doesn’t have uncommitted changes, stashes or settings.</p>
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
