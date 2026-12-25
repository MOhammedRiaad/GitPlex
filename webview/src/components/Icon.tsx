import type { FileChangeKind } from '../../../src/shared/types';
import { FILE_GLYPHS, GIT_ICONS, type GitIconName } from './gitIcons';

/** Git ideas have their own icons. Everything else uses VS Code’s icon font, written as `code:name`. */
export type IconName = GitIconName | `code:${string}`;

/** Decorative, so name the control around it. */
export function Icon({ name }: { name: IconName }) {
  if (name.startsWith('code:')) return <span className={`codicon codicon-${name.slice(5)}`} aria-hidden="true" />;
  return (
    <svg className="git-icon" viewBox="0 0 16 16" width={16} height={16} aria-hidden="true">
      {GIT_ICONS[name as GitIconName]}
    </svg>
  );
}

export function FileBadge({ kind }: { kind: FileChangeKind }) {
  return (
    <svg className={`file-badge kind-${kind}`} viewBox="0 0 16 16" width={16} height={16} aria-hidden="true">
      <rect x={1} y={1} width={14} height={14} rx={3} />
      {FILE_GLYPHS[kind]}
    </svg>
  );
}

export function IconButton({
  icon,
  label,
  onClick,
  disabled,
  expanded,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** For a button that opens and closes something. */
  expanded?: boolean;
}) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} onClick={onClick} disabled={disabled} aria-expanded={expanded}>
      <Icon name={icon} />
    </button>
  );
}
