import { useId } from 'react';
import type { Ref } from '../../../src/shared/types';
import { versionName } from '../lib/format';

const GROUPS: readonly (readonly [Ref['kind'], string])[] = [
  ['local', 'Your branches'],
  ['remote', 'On the remote'],
  ['tag', 'Tags'],
];

/** Chooses a branch or tag. A commit that has no name stays in the list as long as it’s chosen. */
export function VersionSelect({ label, value, refs, onChange }: { label: string; value: string; refs: Ref[]; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {!refs.some((ref) => ref.fullName === value) && <option value={value}>{versionName(value)}</option>}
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
