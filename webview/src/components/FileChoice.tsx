import type { FileChange } from '../../../src/shared/types';
import { KIND_LABEL } from '../lib/format';
import { FileBadge } from './Icon';

/** Files to tick, for forms that work on some of them. */
export function FileChoice({
  label,
  files,
  chosen,
  onChange,
}: {
  label: string;
  files: readonly FileChange[];
  chosen: readonly string[];
  onChange: (paths: string[]) => void;
}) {
  const ticked = new Set(chosen);
  const toggle = (path: string, yes: boolean) =>
    // In the order of the list, whichever way they were ticked.
    onChange(files.map((file) => file.path).filter((other) => (other === path ? yes : ticked.has(other))));
  return (
    <fieldset className="file-choice">
      <legend>
        {label} <span className="hint">{ticked.size} of {files.length}</span>
      </legend>
      <ul className="folder-list" tabIndex={0} aria-label={label}>
        {files.map(({ path, origPath, kind }) => (
          <li key={path}>
            <label className="checkbox">
              <input type="checkbox" checked={ticked.has(path)} onChange={(event) => toggle(path, event.target.checked)} />
              <span className="kind" title={KIND_LABEL[kind]}>
                <FileBadge kind={kind} />
              </span>
              <span className="file-choice-path">{origPath ? `${origPath} → ${path}` : path}</span>
              <span className="visually-hidden"> {KIND_LABEL[kind]}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
