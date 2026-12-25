import type { FileChange } from '../../../src/shared/types';
import { KIND_LABEL, splitPath } from '../lib/format';
import { FileBadge, IconButton, type IconName } from './Icon';
import { useLongList } from './LongList';

export interface FileAction {
  icon: IconName;
  /** Completed with the file name, as in “Stage” to “Stage app.ts”. */
  verb: string;
  /** Goes after the file name. */
  ending?: string;
  run(file: FileChange): void;
  /** Leaves the action out for files it can’t work on. */
  applies?(file: FileChange): boolean;
}

export function FileList({
  label,
  files,
  onOpen,
  actions = [],
  disabled = false,
}: {
  label: string;
  files: FileChange[];
  onOpen: (file: FileChange) => void;
  actions?: FileAction[];
  disabled?: boolean;
}) {
  const [shown, more] = useLongList(files);
  return (
    <ul className="file-list" aria-label={label}>
      {shown.map((file) => {
        const { name, folder } = splitPath(file.path);
        const kind = KIND_LABEL[file.kind];
        const title = file.origPath ? `${file.origPath} → ${file.path}` : file.path;
        return (
          <li key={file.path} className="row">
            <button type="button" className="row-main" title={title} onClick={() => onOpen(file)}>
              <span className="kind" title={kind}>
                <FileBadge kind={file.kind} />
                <span className="visually-hidden">{kind}: </span>
              </span>
              <span className="row-name">{name}</span>
              {folder && <span className="row-detail">{folder}</span>}
            </button>
            {actions.length > 0 && (
              <span className="row-actions">
                {actions.filter((action) => action.applies?.(file) ?? true).map((action) => (
                  <IconButton
                    key={action.verb}
                    icon={action.icon}
                    label={`${action.verb} ${name}${action.ending ? ` ${action.ending}` : ''}`}
                    onClick={() => action.run(file)}
                    disabled={disabled}
                  />
                ))}
              </span>
            )}
          </li>
        );
      })}
      {more}
    </ul>
  );
}
