import { useId } from 'react';
import type { Ref } from '../../../src/shared/types';
import { versionName } from '../lib/format';

const GROUPS: readonly (readonly [Ref['kind'], string])[] = [
  ['local', 'Your branches'],
  ['remote', 'On the remote'],
  ['tag', 'Tags'],
];

interface Props {
  label: string;
  value: string;
  refs: Ref[];
  /** Other versions to list, such as the commit a form was opened for. */
  also?: readonly (string | null | undefined)[];
  describedBy?: string;
  onChange: (value: string) => void;
}

/** Chooses a branch or tag. A commit that has no name stays in the list as long as it’s chosen. */
export function VersionSelect({ label, value, refs, also = [], describedBy, onChange }: Props) {
  const id = useId();
  const unnamed = [...new Set([value, ...also])].filter((version) => typeof version === 'string').filter((version) => !refs.some((ref) => ref.fullName === version));
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} aria-describedby={describedBy} onChange={(event) => onChange(event.target.value)}>
        {unnamed.map((version) => (
          <option key={version} value={version}>
            {versionName(version)}
          </option>
        ))}
        {GROUPS.map(([kind, title]) => {
          const group = refs.filter((ref) => ref.kind === kind);
          return (
            group.length > 0 && (
              <optgroup key={kind} label={title}>
                {group.map((ref) => (
                  <option key={ref.fullName} value={ref.fullName}>
                    {ref.name}
                  </option>
                ))}
              </optgroup>
            )
          );
        })}
      </select>
    </div>
  );
}
