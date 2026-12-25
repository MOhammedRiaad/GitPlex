import type { ConflictKind, FileChange, RepoState } from '../../../src/shared/types';
import { capitalize, splitPath } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { Count } from './Count';
import { FileBadge, IconButton } from './Icon';

type Side = 'ours' | 'theirs';

/** What happened to a file, with the names of both sides. */
export function explainConflict(kind: ConflictKind, ours: string, theirs: string): string {
  switch (kind) {
    case 'both-changed':
      return 'Both sides changed the same lines.';
    case 'both-added':
      return 'Both sides added this file, with different content.';
    case 'both-deleted':
      return 'Both sides deleted or renamed this file.';
    case 'added-here':
      return `Only ${ours} has this file.`;
    case 'added-there':
      return `Only ${theirs} has this file.`;
    case 'deleted-here':
      return `Deleted in ${ours}, changed in ${theirs}.`;
    case 'deleted-there':
      return `Changed in ${ours}, deleted in ${theirs}.`;
  }
}

/** Whether that side has no version of the file, so that choosing it deletes the file. */
export function isMissing(kind: ConflictKind, side: Side): boolean {
  if (kind === 'both-deleted') return true;
  return side === 'ours' ? kind === 'deleted-here' || kind === 'added-there' : kind === 'deleted-there' || kind === 'added-here';
}

/** Helps to decide on each file: one side as a whole, or line by line in the editor. */
export function Conflicts({ repo, beginner }: { repo: RepoState; beginner: boolean }) {
  const { conflicted, sides } = repo;
  if (conflicted.length === 0) return null;
  const names = sides ?? { ours: 'your version', theirs: 'the other version' };
  return (
    <section aria-label="Conflicts">
      <div className="title-row">
        <h2>
          Conflicts
          <Count value={conflicted.length} />
        </h2>
      </div>
      {beginner && (
        <p className="hint">Use one side for the whole file, or open it to decide place by place. If you edit a file yourself, mark it as resolved afterwards.</p>
      )}
      <ul className="conflict-list" aria-label="Files with conflicts">
        {conflicted.map((file) => (
          <Conflict key={file.path} file={file} names={names} />
        ))}
      </ul>
    </section>
  );
}

function Conflict({ file, names }: { file: FileChange; names: Record<Side, string> }) {
  const client = useClient();
  const { start, busy } = useOperations();
  const { name, folder } = splitPath(file.path);
  const kind = file.conflict ?? 'both-changed';
  const hasPlaces = kind === 'both-changed' || kind === 'both-added';
  const openFile = () => void client.request('openDiff', { path: file.path, side: 'conflicted' });
  const choices = kind === 'both-deleted' ? (['ours'] as const) : (['ours', 'theirs'] as const);
  return (
    <li className="conflict">
      <div className="conflict-file">
        <button
          type="button"
          className="row-main"
          title={file.path}
          onClick={hasPlaces ? () => void client.request('openConflict', { path: file.path }) : openFile}
        >
          <FileBadge kind="conflicted" />
          <span className="visually-hidden">Conflict: </span>
          <span className="row-name">{name}</span>
          {folder && <span className="row-detail">{folder}</span>}
        </button>
        {hasPlaces && <IconButton icon="code:go-to-file" label={`Edit ${name} yourself`} onClick={openFile} />}
        <IconButton
          icon="code:check"
          label={`Mark as resolved: ${name}`}
          disabled={busy}
          onClick={() => void start({ type: 'stage', paths: [file.path] })}
        />
      </div>
      <p className="hint">{capitalize(explainConflict(kind, names.ours, names.theirs))}</p>
      <div className="conflict-choices">
        {choices.map((side) => {
          const label = isMissing(kind, side) ? 'Delete the file' : `Use ${names[side]}`;
          return (
            <button
              key={side}
              type="button"
              className="secondary"
              title={label}
              aria-label={`${label}: ${name}`}
              disabled={busy}
              onClick={() => void start({ type: 'resolve', paths: [file.path], side })}
            >
              <span className="ellipsis">{label}</span>
            </button>
          );
        })}
      </div>
    </li>
  );
}
