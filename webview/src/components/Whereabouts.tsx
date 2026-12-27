import { useMemo, useState } from 'react';
import type { Ref, Whereabouts as Places, WhereaboutsBranch } from '../../../src/shared/types';
import { plural } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { Icon, type IconName } from './Icon';

const STATES: Record<WhereaboutsBranch['state'], { icon: IconName; label: string }> = {
  has: { icon: 'code:check', label: 'Has it' },
  copy: { icon: 'copy-commit', label: 'Has a copy' },
  undone: { icon: 'revert', label: 'Had it, and took it back' },
  no: { icon: 'code:circle-slash', label: 'Doesn’t have it' },
};
/** More names than that are only counted. */
const MAX_NAMES = 5;

/** Which branches and versions have a commit. Opened by hand, because it looks through the whole history. */
export function Whereabouts({ oid, refs }: { oid: string; refs: readonly Ref[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Where is this commit?</summary>
      {/* Another commit starts over, so that it never shows the answer for the last one. */}
      {open && <Answer key={oid} oid={oid} refs={refs} />}
    </details>
  );
}

function Answer({ oid, refs }: { oid: string; refs: readonly Ref[] }) {
  const client = useClient();
  const tips = useMemo(() => JSON.stringify(refs.map((ref) => [ref.fullName, ref.oid])), [refs]);
  const { value, error } = useLoaded<Places>(() => client.request('getWhereabouts', { oid }), oid, tips);
  if (error) return <p role="alert" className="hint">{error}</p>;
  if (!value) return <p role="status" className="hint">Looking through your branches…</p>;
  const shown = value.branches.filter((branch) => branch.state !== 'no' || branch.main || branch.current);
  const others = value.branches.filter((branch) => !shown.includes(branch));
  return (
    <div className="whereabouts">
      <p>{describeMain(value.branches)}</p>
      <p>{describeVersions(value)}</p>
      <ul className="file-list" aria-label="Branches and this commit">
        {shown.map((branch) => (
          <Row key={`${branch.kind} ${branch.name}`} branch={branch} />
        ))}
      </ul>
      {others.length > 0 && <p className="hint">Not in {names(others.map(({ name }) => name))}.</p>}
      {shown.some(({ state }) => state === 'no') && (
        <p className="hint">If it was combined with other commits on the way there, Git can’t recognize it anymore.</p>
      )}
    </div>
  );
}

function Row({ branch: { name, kind, state, commit, current } }: { branch: WhereaboutsBranch }) {
  const client = useClient();
  const { icon, label } = STATES[state];
  return (
    <li className={`row whereabouts-${state}`}>
      <span className="row-main">
        <Icon name={icon} />
        <span className="row-name">{name}</span>
        <span className="row-detail">{current && kind === 'local' ? `${label} (current branch)` : label}</span>
      </span>
      {commit && (
        <button
          type="button"
          className="link"
          aria-label={state === 'copy' ? `Show the copy on ${name}` : `Show what took it back on ${name}`}
          onClick={() => void client.request('openGraph', { target: { commit } })}
        >
          Show
        </button>
      )}
    </li>
  );
}

/** What people ask first: has it arrived? The branch here and the one on the remote can differ. */
export function describeMain(branches: readonly WhereaboutsBranch[]): string {
  const main = branches.filter((branch) => branch.main);
  if (main.length === 0) return 'This project has no main branch to look at.';
  const arrived = (branch: WhereaboutsBranch) => branch.state === 'has' || branch.state === 'copy';
  const [here, there] = (['local', 'remote'] as const).map((kind) => main.find((branch) => branch.kind === kind));
  const name = (here ?? there)!.name;
  if (main.every(arrived)) return main.every(({ state }) => state === 'copy') ? `This change is in ${name}, as a copy.` : `This change is in ${name}.`;
  if (main.every(({ state }) => state === 'undone')) return `This change was in ${name}, but was taken back.`;
  if (here && there && here.state === 'undone' && arrived(there)) return `You took this change back in your ${here.name}. It’s still in ${there.name}.`;
  if (here && there && there.state === 'undone' && arrived(here)) return `This change was taken back in ${there.name}. Your ${here.name} still has it.`;
  if (here && there && arrived(there)) return `This change is in ${there.name}. Pull to get it into your ${here.name}.`;
  if (here && there && arrived(here)) return `This change is in your ${here.name}, but not in ${there.name} yet.`;
  return main.some(({ state }) => state === 'undone') ? `This change was in ${name}, but was taken back.` : `This change isn’t in ${name} yet.`;
}

export function describeVersions({ versions, tags }: Places): string {
  if (tags === 0) return 'This project has no tagged versions.';
  if (versions.length === 0) return 'No tagged version has it yet.';
  const rest = versions.length - 1;
  return `The first version with it is ${versions[0]}${rest === 0 ? '' : `, and ${plural(rest, 'other tag')} ${rest === 1 ? 'has' : 'have'} it too`}.`;
}

function names(all: readonly string[]): string {
  const more = all.length - MAX_NAMES;
  if (more > 1) return `${all.slice(0, MAX_NAMES).join(', ')} and ${more} more branches`;
  return all.length === 1 ? all[0]! : `${all.slice(0, -1).join(', ')} or ${all.at(-1)}`;
}
