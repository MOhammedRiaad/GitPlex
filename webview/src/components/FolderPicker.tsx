import { useEffect, useRef, useState } from 'react';
import type { ShownFolders } from '../../../src/shared/types';
import { type FolderNode, folderState, folderTree, isFixed, sameFolders, toggleFolder } from '../lib/folders';
import { useOperations } from '../lib/operations';
import { Icon, IconButton } from './Icon';

/** Chooses which folders of the project are on disk. */
export function FolderPicker({ folders }: { folders: ShownFolders }) {
  const { start, busy } = useOperations();
  const tree = folderTree(folders.available, folders.chosen);
  const everything = tree.map((node) => node.path);
  const current = folders.active ? folders.chosen : everything;
  const [selection, setSelection] = useState(current);
  if (tree.length === 0) return <p className="hint">There are no folders in this project yet.</p>;
  const all = everything.every((path) => folderState(selection, path) === 'all');
  return (
    <>
      <ul className="folder-list" aria-label="Folders on your disk">
        {tree.map((node) => (
          <TopFolder
            key={node.path}
            node={node}
            selection={selection}
            onToggle={(path, on) => setSelection(toggleFolder(tree, selection, path, on))}
          />
        ))}
      </ul>
      <p className="hint">Files at the top of the project always stay.</p>
      <div className="button-row">
        <button
          type="button"
          className="primary"
          disabled={busy || selection.length === 0 || sameFolders(selection, current)}
          onClick={() => void start(all ? { type: 'showAllFolders' } : { type: 'showFolders', folders: selection })}
        >
          {all && folders.active ? 'Show all folders' : 'Show only the chosen folders'}
        </button>
        {folders.active && !all && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void start({ type: 'showAllFolders' })}>
            Show all folders
          </button>
        )}
      </div>
    </>
  );
}

function TopFolder({
  node: { path, children },
  selection,
  onToggle,
}: {
  node: FolderNode;
  selection: string[];
  onToggle: (path: string, on: boolean) => void;
}) {
  const [open, setOpen] = useState(() => folderState(selection, path) === 'some');
  return (
    <li>
      <div className="folder">
        {children.length > 0 ? (
          <span className="folder-toggle">
            <IconButton
              icon={open ? 'code:chevron-down' : 'code:chevron-right'}
              label={`${open ? 'Hide' : 'Show'} folders in ${path}`}
              onClick={() => setOpen(!open)}
            />
          </span>
        ) : (
          <span className="folder-toggle" />
        )}
        <FolderBox path={path} label={path} selection={selection} onToggle={onToggle} />
      </div>
      {open && (
        <ul className="folder-children" aria-label={`Folders in ${path}`}>
          {children.map((child) => (
            <li key={child}>
              <FolderBox path={child} label={child.slice(path.length + 1)} selection={selection} onToggle={onToggle} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function FolderBox({
  path,
  label,
  selection,
  onToggle,
}: {
  path: string;
  label: string;
  selection: string[];
  onToggle: (path: string, on: boolean) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  const state = folderState(selection, path);
  useEffect(() => {
    box.current!.indeterminate = state === 'some';
  }, [state]);
  return (
    <label className="checkbox" title={path}>
      <input
        ref={box}
        type="checkbox"
        checked={state === 'all'}
        disabled={isFixed(selection, path)}
        onChange={(event) => onToggle(path, event.target.checked)}
      />
      <Icon name="code:folder" />
      {label}
    </label>
  );
}
