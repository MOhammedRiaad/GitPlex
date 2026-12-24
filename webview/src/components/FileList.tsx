import type { FileChange } from '../../../src/shared/types';
import { KIND_LABEL, splitPath } from '../lib/format';
import { IconButton } from './Icon';

export interface FileAction {
  icon: string;
  /** Completed with the file name, as in “Stage” to “Stage app.ts”. */
  verb: string;
  run(file: FileChange): void;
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
  return (
    <ul className="file-list" aria-label={label}>
      {files.map((file) => {
        const { name, folder } = splitPath(file.path);
        const kind = KIND_LABEL[file.kind];
        const title = file.origPath ? `${file.origPath} → ${file.path}` : file.path;
        return (
          <li key={file.path} className="row">
            <button type="button" className="row-main" title={title} onClick={() => onOpen(file)}>
              <span className={`kind kind-${file.kind}`} title={kind.name}>
                <span aria-hidden="true">{kind.letter}</span>
                <span className="visually-hidden">{kind.name}: </span>
              </span>
              <span className="row-name">{name}</span>
              {folder && <span className="row-detail">{folder}</span>}
            </button>
            {actions.length > 0 && (
              <span className="row-actions">
                {actions.map((action) => (
                  <IconButton
                    key={action.verb}
                    icon={action.icon}
                    label={`${action.verb} ${name}`}
                    onClick={() => action.run(file)}
                    disabled={disabled}
                  />
                ))}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
