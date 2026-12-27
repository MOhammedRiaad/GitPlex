import { type ReactNode, useId, useState } from 'react';
import type {
  Hook,
  Hooks,
  LargeFiles,
  Mode,
  ProjectSetup,
  RepoState,
  Section,
  ShownFolders,
  Signing,
  Submodule,
} from '../../../src/shared/types';
import { plural } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { FolderPicker } from './FolderPicker';
import { Icon, IconButton, type IconName } from './Icon';
import { ProjectHealth } from './ProjectHealth';
import { Backup, LineEndings, Memory, Preferences, Remotes, Space, Speeds, Who } from './SetupBasics';

/** A tab for what you set up once, and not with every commit. */
export function Setup({ repo, mode }: { repo: RepoState; mode: Mode }) {
  const client = useClient();
  const { value: setup, error } = useLoaded<ProjectSetup>(() => client.request('getSetup', {}), repo);
  const { busy } = useOperations();
  const beginner = mode === 'beginner';
  return (
    <main className="setup-view">
      <header>
        <h1>
          <Icon name="code:settings-gear" />
          Project setup
          <span className="hint">{repo.name}</span>
        </h1>
        {beginner && <p className="hint">Most projects only need your name and a remote. Everything else is optional.</p>}
      </header>
      {error && <p role="alert" className="hint">{error}</p>}
      {!setup && !error && <p role="status" className="hint">Loading…</p>}
      {setup && (
        <>
          <Part
            icon="code:account"
            title="Your name and email"
            about="Git writes them into every commit, so that others know who made it."
            section={setup.identity}
          >
            {(identity) => <Who key={JSON.stringify(identity)} identity={identity} />}
          </Part>
          <Part
            icon="remote"
            title="Remotes"
            about="Where you share this project, such as a repository on GitHub or GitLab. You push to it and pull from it."
            section={setup.remotes}
          >
            {(remotes) => <Remotes remotes={remotes} />}
          </Part>
          <Part
            icon="submodule"
            title="Repositories inside this one"
            about="Use another project in yours, at an exact version. Git calls these submodules."
            section={setup.submodules}
          >
            {(submodules) => <Submodules submodules={submodules} />}
          </Part>
          <Part
            icon="code:folder-opened"
            title="Folders on your disk"
            about="Hide the folders you don’t work on. Handy in very large projects. Git calls this a sparse checkout."
            section={setup.folders}
          >
            {(folders) => <Folders folders={folders} />}
          </Part>
          <Part
            icon="code:file-media"
            title="Large files"
            about="Keep videos, images and other big files out of the history, so that the project stays quick to download. This uses Git LFS."
            section={setup.largeFiles}
          >
            {(largeFiles) => <Large largeFiles={largeFiles} />}
          </Part>
          <Part
            icon="code:whitespace"
            title="Line endings"
            about="Windows ends lines in another way than Mac and Linux. Store them the same way for everyone on this project."
            section={NOTHING_TO_READ}
          >
            {() => <LineEndings />}
          </Part>
          <Part
            icon="code:checklist"
            title="Checks"
            about="Run your tests or another command by itself, for example before each commit. Git calls these hooks."
            section={setup.hooks}
          >
            {(hooks) => <Checks hooks={hooks} />}
          </Part>
          <Part
            icon="code:key"
            title="Signed commits"
            about="Prove that your commits come from you, with a key that only you have."
            section={setup.signing}
          >
            {(signing) => <Sign signing={signing} />}
          </Part>
          <Part
            icon="code:settings"
            title="How Git works for you"
            about="These apply to all your projects, also when you use Git in a terminal."
            section={setup.preferences}
          >
            {(preferences) => (
              <>
                <Preferences preferences={preferences} />
                {setup.memory?.ok && <Memory count={setup.memory.value} />}
              </>
            )}
          </Part>
          {setup.speed && (
            <Part
              icon="code:dashboard"
              title="Faster in large projects"
              about="These apply to this project only. Small projects don’t need them."
              section={setup.speed}
            >
              {(speed) => <Speeds speed={speed} />}
            </Part>
          )}
          <Part
            icon="code:save"
            title="Backup"
            about="Keep the whole project in one file, for a USB stick or to move to another computer. Git calls this a bundle."
            section={NOTHING_TO_READ}
          >
            {() => <Backup hasCommits={repo.head.oid !== null} />}
          </Part>
          <Part
            icon="code:archive"
            title="Disk space"
            about="Make the project smaller without losing any of your work."
            section={setup.space}
          >
            {(space) => <Space space={space} />}
          </Part>
        </>
      )}
      {/* Also when nothing above can be read, because that’s when it’s needed most. */}
      {(setup || error) && (
        <Part
          icon="code:pulse"
          title="Damage"
          about="After a power cut or problems with a disk, check whether all of the project’s history is still there."
          section={NOTHING_TO_READ}
        >
          {() => <ProjectHealth busy={busy} />}
        </Part>
      )}
    </main>
  );
}

const NOTHING_TO_READ: Section<null> = { ok: true, value: null };

function Part<T>({
  icon,
  title,
  about,
  section,
  children,
}: {
  icon: IconName;
  title: string;
  about: string;
  section: Section<T>;
  children: (value: T) => ReactNode;
}) {
  const id = useId();
  return (
    <section className="setup-part" aria-labelledby={id}>
      <div className="setup-about">
        <h2 id={id}>
          <Icon name={icon} />
          {title}
        </h2>
        <p className="hint">{about}</p>
      </div>
      <div className="setup-content">
        {section.ok ? children(section.value) : <p className="hint">This couldn’t be read. {section.problem}</p>}
      </div>
    </section>
  );
}

const SUBMODULE_STATUS: Record<Submodule['status'], string> = {
  missing: 'not downloaded yet',
  recorded: 'at the version this project uses',
  different: 'at another version than this project uses',
};

function Submodules({ submodules }: { submodules: Submodule[] }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const missing = submodules.filter(({ status }) => status === 'missing').map(({ path }) => path);
  const update = (paths: string[], latest: boolean) => void start({ type: 'updateSubmodules', paths, latest });
  return (
    <>
      {submodules.length === 0 ? (
        <p>There are none in this project.</p>
      ) : (
        <ul className="setup-list" aria-label="Repositories inside this one">
          {submodules.map(({ path, url, status, branch, changes }) => (
            <li key={path}>
              <div className="setup-item">
                <strong>{path}</strong>
                <span className="hint">
                  {SUBMODULE_STATUS[status]}
                  {branch && `, on ${branch}`}
                  {changes > 0 && `, with ${plural(changes, 'uncommitted change')}`}
                </span>
                <span className="hint">{url}</span>
              </div>
              <div className="button-row">
                {status !== 'recorded' && (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={status === 'missing' ? `Download ${path}` : `Go to the project’s version of ${path}`}
                    disabled={busy}
                    onClick={() => update([path], false)}
                  >
                    {status === 'missing' ? 'Download' : 'Go to the project’s version'}
                  </button>
                )}
                {status !== 'missing' && (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Get the newest version of ${path}`}
                      disabled={busy}
                      onClick={() => update([path], true)}
                    >
                      Get the newest version
                    </button>
                    <IconButton
                      icon="code:link-external"
                      label={`Open ${path} in a new window`}
                      onClick={() => void client.request('openSubmodule', { path }).catch(report)}
                    />
                  </>
                )}
                <IconButton
                  icon="code:trash"
                  label={`Remove ${path}`}
                  disabled={busy}
                  onClick={() => void start({ type: 'removeSubmodule', path })}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="button-row">
        {missing.length > 1 && (
          <button type="button" className="primary" disabled={busy} onClick={() => update(missing, false)}>
            <Icon name="code:cloud-download" />
            Download all {missing.length}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void start({ type: 'addSubmodule', url: '', folder: '' })}
        >
          <Icon name="code:add" />
          Add a repository
        </button>
      </div>
    </>
  );
}

function Folders({ folders }: { folders: ShownFolders }) {
  const { start, busy } = useOperations();
  if (folders.ownPatterns) {
    return (
      <>
        <p>Someone wrote patterns by hand to choose what’s on your disk. Show all folders first to choose some here.</p>
        <div className="button-row">
          <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'showAllFolders' })}>
            Show all folders
          </button>
        </div>
      </>
    );
  }
  // Starts over with what’s on disk after it changed.
  return <FolderPicker key={JSON.stringify([folders.active, folders.chosen, folders.available])} folders={folders} />;
}

function Large({ largeFiles }: { largeFiles: LargeFiles }) {
  const { start, busy } = useOperations();
  const { version, patterns, files, placeholders, uploads } = largeFiles;
  if (version === null) {
    return (
      <>
        {patterns.length > 0 && (
          <p className="setup-problem">
            <Icon name="code:warning" />
            <span>
              This project stores some files with Git LFS ({patterns.join(', ')}). Without it, you only get small placeholders.
            </span>
          </p>
        )}
        <p>
          Git LFS isn’t installed on this computer. Get it from{' '}
          <a href="https://git-lfs.com" rel="noopener noreferrer">
            git-lfs.com
          </a>
          , then open this page again.
        </p>
      </>
    );
  }
  return (
    <>
      {patterns.length === 0 ? (
        <p>All files are in the normal history. Consider this for files over 50 MB.</p>
      ) : (
        <>
          <ul className="setup-list" aria-label="Stored with Git LFS">
            {patterns.map((pattern) => (
              <li key={pattern}>
                <div className="setup-item">
                  <code>{pattern}</code>
                </div>
                <IconButton
                  icon="code:trash"
                  label={`Stop storing ${pattern} with Git LFS`}
                  disabled={busy}
                  onClick={() => void start({ type: 'untrackLargeFiles', pattern })}
                />
              </li>
            ))}
          </ul>
          <p className="hint">
            {files === 0 ? 'No committed files match yet.' : `${plural(files, 'committed file')} ${files === 1 ? 'is' : 'are'} stored this way.`}
          </p>
        </>
      )}
      {patterns.length > 0 && (placeholders > 0 || uploads === 'missing') && (
        <p className="setup-problem">
          <Icon name="code:warning" />
          <span>
            {placeholders > 0
              ? `${plural(placeholders, 'file')} ${placeholders === 1 ? 'is' : 'are'} only a placeholder on your disk.`
              : 'Git LFS isn’t set up in this repository, so pushes wouldn’t upload large files.'}
          </span>
        </p>
      )}
      {uploads === 'blocked' && (
        <p className="setup-problem">
          <Icon name="code:warning" />
          <span>Another check runs before each push, in the place Git LFS needs. Add the line “git lfs pre-push "$@"” to it.</span>
        </p>
      )}
      <div className="button-row">
        {patterns.length > 0 && uploads !== 'blocked' && (placeholders > 0 || uploads === 'missing') && (
          <button type="button" className="primary" disabled={busy} onClick={() => void start({ type: 'downloadLargeFiles' })}>
            {placeholders > 0 ? `Download ${plural(placeholders, 'file')}` : 'Set up Git LFS'}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy || uploads === 'blocked'}
          onClick={() => void start({ type: 'trackLargeFiles', pattern: '' })}
        >
          <Icon name="code:add" />
          Store files with Git LFS
        </button>
      </div>
    </>
  );
}

const MOMENTS: Record<string, string> = {
  'pre-commit': 'Before each commit',
  'prepare-commit-msg': 'Fills in commit messages',
  'commit-msg': 'Checks each commit message',
  'post-commit': 'After each commit',
  'pre-merge-commit': 'Before each merge commit',
  'post-merge': 'After each merge',
  'post-checkout': 'After switching branches',
  'pre-rebase': 'Before each rebase',
  'post-rewrite': 'After editing commits',
  'pre-push': 'Before each push',
};

function Checks({ hooks }: { hooks: Hooks }) {
  const { start, busy } = useOperations();
  // Nobody can turn these off, and Git LFS brings four of them.
  const own = hooks.items.filter((hook) => !(hook.lfs && hook.enabled));
  return (
    <>
      {own.length === 0 ? (
        <p>{hooks.items.length === 0 ? 'Nothing runs by itself in this repository.' : 'You have no checks of your own yet.'}</p>
      ) : (
        <ul className="setup-list" aria-label="Checks">
          {own.map((hook) => (
            <Check key={hook.name} hook={hook} shared={hooks.shared} />
          ))}
        </ul>
      )}
      {own.length < hooks.items.length && <p className="hint">Git LFS also has its own, which it needs to store large files.</p>}
      {hooks.shared ? (
        <p className="hint">This project keeps its checks in “{hooks.folder}”. Change them there, because everyone who uses it gets them.</p>
      ) : (
        <div className="button-row">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void start({ type: 'addHook', name: 'pre-commit', command: '' })}
          >
            <Icon name="code:add" />
            Add a check
          </button>
        </div>
      )}
    </>
  );
}

function Check({ hook: { name, enabled, lfs }, shared }: { hook: Hook; shared: boolean }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const moment = MOMENTS[name];
  return (
    <li>
      <label className="checkbox setup-item">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy || shared}
          onChange={(event) => void start({ type: 'toggleHook', name, enabled: event.target.checked })}
        />
        <span>
          {moment ?? name} <span className="hint">{lfs ? `${name}, needed by Git LFS` : moment && name}</span>
        </span>
      </label>
      <IconButton
        icon="code:go-to-file"
        label={`Open the file of ${name}`}
        onClick={() => void client.request('openHook', { name }).catch(report)}
      />
    </li>
  );
}

function Sign({ signing }: { signing: Signing }) {
  const { start, busy } = useOperations();
  const id = useId();
  const { enabled, keys, ssh } = signing;
  const [chosen, setChosen] = useState<string | null>(null);
  const [everywhere, setEverywhere] = useState(false);
  const inUse = keys.find((key) => key.key === signing.key);
  const key = keys.find((candidate) => candidate.key === chosen) ?? inUse ?? keys[0];
  return (
    <>
      <p className={enabled ? 'all-clear' : undefined}>
        {enabled && <Icon name="code:verified" />}
        {enabled
          ? `Your commits get signed${inUse ? ` with ${inUse.label}` : signing.key ? ` with ${signing.key}` : ''}.`
          : 'Your commits aren’t signed.'}
      </p>
      {key ? (
        <>
          <div className="field">
            <label htmlFor={id}>Key</label>
            <select id={id} value={key.key} onChange={(event) => setChosen(event.target.value)}>
              {keys.map((candidate) => (
                <option key={candidate.key} value={candidate.key}>
                  {candidate.format === 'ssh' ? 'SSH' : 'GPG'}: {candidate.label}
                </option>
              ))}
            </select>
          </div>
          <label className="checkbox">
            <input type="checkbox" checked={everywhere} onChange={(event) => setEverywhere(event.target.checked)} />
            In all my projects
          </label>
        </>
      ) : (
        <p>
          There’s no key on this computer yet.
          {ssh && (
            <>
              {' '}
              To create one, run <code>ssh-keygen -t ed25519</code> in a terminal, then open this page again.
            </>
          )}
        </p>
      )}
      {(key || enabled) && (
        <div className="button-row">
          {key && (
            <button
              type="button"
              className={enabled ? 'secondary' : 'primary'}
              disabled={busy}
              onClick={() => void start({ type: 'startSigning', format: key.format, key: key.key, everywhere })}
            >
              {enabled ? 'Use this key' : 'Sign my commits'}
            </button>
          )}
          {enabled && (
            <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'stopSigning' })}>
              Stop signing
            </button>
          )}
        </div>
      )}
    </>
  );
}
