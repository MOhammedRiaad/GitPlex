import type { ReactNode } from 'react';
import type { FileChange } from '../../../src/shared/types';
import { KIND_LABEL } from '../lib/format';
import { FileBadge } from './Icon';
import { useLongList } from './LongList';

/** Files to tick, for forms that work on some of them. */
export function FileChoice({
  label,
  files,
  chosen,
  partly,
  extra,
  onToggle,
}: {
  label: string;
  files: readonly FileChange[];
  chosen: readonly string[];
  /** Files of which only a part is chosen, with words for how much. */
  partly?: ReadonlyMap<string, string>;
  /** What else to show for a file. */
  extra?: (file: FileChange) => ReactNode;
  onToggle: (path: string, yes: boolean) => void;
}) {
  const ticked = new Set(chosen);
  const [shown, more] = useLongList(files);
  return (
    <fieldset className="file-choice">
      <legend>
        {label} <span className="hint">{ticked.size} of {files.length}</span>
      </legend>
      <ul className="folder-list" tabIndex={0} aria-label={label}>
        {shown.map((file) => {
          const { path, origPath, kind } = file;
          const part = partly?.get(path);
          return (
            <li key={path}>
              <label className="checkbox">
                <input
                  ref={(box) => {
                    if (box) box.indeterminate = part !== undefined;
                  }}
                  type="checkbox"
                  checked={ticked.has(path)}
                  // A part becomes the whole file first, and not nothing.
                  onChange={(event) => onToggle(path, part !== undefined || event.target.checked)}
                />
                <span className="kind" title={KIND_LABEL[kind]}>
                  <FileBadge kind={kind} />
                </span>
                <span className="file-choice-path">
                  {origPath ? `${origPath} → ${path}` : path}
                  {part && <span className="hint"> {part}</span>}
                </span>
                <span className="visually-hidden"> {KIND_LABEL[kind]}</span>
              </label>
              {extra?.(file)}
            </li>
          );
        })}
        {more}
      </ul>
    </fieldset>
  );
}

/** Ticks or unticks a file, and keeps the order of the list. */
export function withFile(files: readonly FileChange[], chosen: readonly string[], path: string, yes: boolean): string[] {
  const ticked = new Set(chosen);
  return files.map((file) => file.path).filter((other) => (other === path ? yes : ticked.has(other)));
}
