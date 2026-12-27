import { memo, useCallback, useId, useMemo, useState } from 'react';
import type { ConflictTarget } from '../../../src/shared/protocol';
import type { ConflictFile, ConflictPlace, FileChange, PlaceChoice, RepoState } from '../../../src/shared/types';
import { plural, splitPath } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { isMissing } from './Conflicts';
import { Icon } from './Icon';

type Side = 'ours' | 'theirs';
type Names = Record<Side, string>;

/** A tab for one file with conflicts, to decide place by place which side to keep. */
export function ConflictEditor({ repo, target }: { repo: RepoState; target: ConflictTarget }) {
  const client = useClient();
  if (repo.root !== target.root) {
    return <p className="empty">This file is in another repository. Choose that one in the sidebar to go on.</p>;
  }
  const { name, folder } = splitPath(target.path);
  const file = repo.conflicted.find(({ path }) => path === target.path);
  return (
    <main className="conflict-view">
      <header className="lines-header">
        <h1 title={target.path}>
          <Icon name="merge" />
          {name}
          {folder && <span className="hint">{folder}</span>}
        </h1>
        {file && (
          <button
            type="button"
            className="link"
            onClick={() => void client.request('openDiff', { path: target.path, side: 'conflicted' })}
          >
            <Icon name="code:go-to-file" />
            Edit it yourself
          </button>
        )}
      </header>
      {file ? <Content repo={repo} file={file} /> : <Settled repo={repo} />}
    </main>
  );
}

function Content({ repo, file }: { repo: RepoState; file: FileChange }) {
  const client = useClient();
  const { start, busy } = useOperations();
  const { path } = file;
  const names = repo.sides ?? { ours: 'your version', theirs: 'the other version' };
  const { value, error } = useLoaded<ConflictFile>(() => client.request('getConflict', { path }), repo);
  if (error) return <p role="alert" className="empty">{error}</p>;
  if (!value) return <p role="status" className="empty">Loading…</p>;
  switch (value.status) {
    case 'places':
      return <Places path={path} id={value.id} places={value.places} names={names} />;
    case 'none':
      return <Settled repo={repo} />;
    case 'unmarked':
      return (
        <div className="empty">
          <p>Nothing in this file is marked as a conflict. Check that it looks right, then mark it as resolved.</p>
          <button type="button" className="primary" disabled={busy} onClick={() => void start({ type: 'stage', paths: [path] })}>
            Mark as resolved
          </button>
        </div>
      );
    case 'unsupported':
      return (
        <div className="empty">
          <p>{value.reason}</p>
          <div className="button-row">
            {(['ours', 'theirs'] as const).map((side) => (
              <button
                key={side}
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void start({ type: 'resolve', paths: [path], side })}
              >
                {isMissing(file.conflict ?? 'both-changed', side) ? `Delete the file, as in ${names[side]}` : `Use ${names[side]}`}
              </button>
            ))}
          </div>
        </div>
      );
  }
}

/** What to do after a file is done. */
function Settled({ repo }: { repo: RepoState }) {
  const client = useClient();
  const { start, busy } = useOperations();
  const next = repo.conflicted[0];
  return (
    <div className="empty">
      <p className="all-clear">
        <Icon name="code:pass" />
        This file has no conflicts anymore.
      </p>
      {next ? (
        <>
          <p>{plural(repo.conflicted.length, 'file')} left.</p>
          <button type="button" className="primary" onClick={() => void client.request('openConflict', { path: next.path })}>
            Next: {splitPath(next.path).name}
          </button>
        </>
      ) : (
        repo.inProgress && (
          <button type="button" className="primary" disabled={busy} onClick={() => void start({ type: 'continue' })}>
            Go on with the {repo.inProgress}
          </button>
        )
      )}
    </div>
  );
}

/** Compact deterministic hash (FNV-1a 32-bit pair) so React/Map keys stay small even for huge conflicts. */
function hashContent(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${text.length}`;
}

/** Names places by what’s in them in O(P) time, so choices stay when someone edits another part of the file. */
function keysOf(places: readonly ConflictPlace[]): string[] {
  const hashes = places.map(({ ours, theirs }) => hashContent(JSON.stringify([ours, theirs])));
  const totals = new Map<string, number>();
  for (const hash of hashes) totals.set(hash, (totals.get(hash) ?? 0) + 1);
  const seen = new Map<string, number>();
  return hashes.map((hash) => {
    const ordinal = seen.get(hash) ?? 0;
    seen.set(hash, ordinal + 1);
    return `${ordinal}/${totals.get(hash)!}:${hash}`;
  });
}

function Places({ path, id, places, names }: { path: string; id: string; places: ConflictPlace[]; names: Names }) {
  const { start, busy } = useOperations();
  const [choices, setChoices] = useState<ReadonlyMap<string, PlaceChoice>>(new Map());
  const keys = useMemo(() => keysOf(places), [places]);
  const list = keys.map((key) => choices.get(key) ?? null);
  const decided = list.filter((choice) => choice !== null).length;

  const choose = useCallback((key: string, choice: PlaceChoice | null) => {
    setChoices((prev) => {
      const next = new Map(prev);
      if (choice) next.set(key, choice);
      else next.delete(key);
      return next;
    });
  }, []);
  const save = async () => {
    const result = await start({ type: 'resolvePlaces', path, conflict: id, choices: list });
    // Those places are gone now, and what’s left has no choice yet.
    if (result?.status === 'done') setChoices(new Map());
  };
  return (
    <>
      <div className="lines-toolbar">
        <button type="button" className="primary" disabled={busy || decided === 0} onClick={() => void save()}>
          <Icon name="code:check" />
          {decided === 0 || decided === places.length ? 'Resolve file' : `Save ${decided} of ${places.length} places`}
        </button>
        {(['ours', 'theirs'] as const).map((side) => (
          <button
            key={side}
            type="button"
            className="secondary"
            title={`Use ${names[side]} in every place`}
            disabled={busy}
            onClick={() => setChoices(new Map(keys.map((key) => [key, side])))}
          >
            <span className="ellipsis">All from {names[side]}</span>
          </button>
        ))}
        <p className="hint" role="status">
          {decided === places.length
            ? 'Every place is decided.'
            : `${decided} of ${plural(places.length, 'place')} decided. The rest of the file has no conflicts.`}
        </p>
      </div>
      <div className="places">
        {places.map((place, index) => (
          <Place
            key={keys[index]}
            placeKey={keys[index]!}
            place={place}
            title={`Place ${index + 1} of ${places.length}`}
            names={names}
            choice={list[index]!}
            onChoose={choose}
          />
        ))}
      </div>
    </>
  );
}

const Place = memo(function Place({
  placeKey,
  place,
  title,
  names,
  choice,
  onChoose,
}: {
  placeKey: string;
  place: ConflictPlace;
  title: string;
  names: Names;
  choice: PlaceChoice | null;
  onChoose: (key: string, choice: PlaceChoice | null) => void;
}) {
  const group = useId();
  const kept = (choice?.split('-') ?? []) as Side[];
  const radio = (value: PlaceChoice) => (
    <input type="radio" name={group} checked={choice === value} onChange={() => onChoose(placeKey, value)} />
  );
  return (
    <fieldset className="place">
      <legend>
        {title}, <span className="hint">line {place.line}</span>
      </legend>
      <Surroundings lines={place.before} />
      <div className="sides">
        {(['ours', 'theirs'] as const).map((side) => (
          <div key={side} className={`side side-${side}${kept.includes(side) ? ' kept' : choice ? ' dropped' : ''}`}>
            <label className="checkbox">
              {radio(side)}
              <span className="ellipsis" title={names[side]}>
                Use {names[side]}
              </span>
            </label>
            {place[side].length === 0 ? (
              <p className="hint">These lines aren’t in this version.</p>
            ) : (
              <pre tabIndex={0} role="region" aria-label={`${title}, version from ${names[side]}`}>
                {place[side].join('\n')}
              </pre>
            )}
          </div>
        ))}
      </div>
      <div className="place-both">
        <label className="checkbox">
          {radio('ours-theirs')}
          <span>Use both, {names.ours} first</span>
        </label>
        <label className="checkbox">
          {radio('theirs-ours')}
          <span>Use both, {names.theirs} first</span>
        </label>
        {choice && (
          <button type="button" className="link" onClick={() => onChoose(placeKey, null)}>
            Decide later
          </button>
        )}
      </div>
      {place.base && (
        <details>
          <summary>Before both changes</summary>
          {place.base.length === 0 ? (
            <p className="hint">These lines are new on both sides.</p>
          ) : (
            <pre tabIndex={0} role="region" aria-label={`${title}, before both changes`}>
              {place.base.join('\n')}
            </pre>
          )}
        </details>
      )}
      <Surroundings lines={place.after} />
    </fieldset>
  );
});

function Surroundings({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return <pre className="surroundings">{lines.join('\n')}</pre>;
}
