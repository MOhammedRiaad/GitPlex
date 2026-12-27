import { useEffect, useId, useRef, useState } from 'react';
import type { Mode, Ref, RepoState } from '../../../src/shared/types';
import { ChoiceList } from './ChoiceList';
import { Icon } from './Icon';

/** More than the host takes, and more than a graph can show usefully. */
export const MAX_CHOSEN = 200;
const FILTER_FROM = 8;

/** Which history the graph shows. It lasts while the tab is open. */
export interface GraphFilter {
  show: 'all' | 'current' | 'chosen';
  /** Full names, for `chosen`. */
  refs: string[];
  /** Leaves out commits that came in through merges. */
  firstParent: boolean;
}

export const EVERYTHING: GraphFilter = { show: 'all', refs: [], firstParent: false };

/** The current branch and the branch it pushes to, or nothing when there’s no branch. */
export function currentRefs({ head, refs }: Pick<RepoState, 'head' | 'refs'>): string[] {
  if (!head.branch || !head.oid) return [];
  const local = `refs/heads/${head.branch}`;
  const remote = head.upstream && !head.upstreamGone ? refs.find((ref) => ref.kind === 'remote' && ref.name === head.upstream) : undefined;
  return remote ? [local, remote.fullName] : [local];
}

/** The names for the host, or nothing when all are shown. */
export function shownRefs(filter: GraphFilter, repo: RepoState): string[] | undefined {
  if (filter.show === 'all') return undefined;
  if (filter.show === 'current') return currentRefs(repo);
  return filter.refs;
}

export function filterLabel({ show, refs, firstParent }: GraphFilter): string {
  const which = show === 'all' ? 'all' : show === 'current' ? 'current' : `${refs.length} chosen`;
  return `Branches: ${which}${firstParent ? ', main line' : ''}`;
}

/** Short names, the first few of them, for the note about what’s hidden. */
export function listNames(fullNames: readonly string[]): string {
  const names = fullNames.map((name) => name.replace(/^refs\/(?:heads|remotes|tags)\//, ''));
  if (names.length <= 3) return names.join(' and ').replace(/ and (?=.* and )/g, ', ');
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

const DETAIL: Record<Ref['kind'], string> = { local: 'your branch', remote: 'on the remote', tag: 'tag' };

export function GraphFilterDialog({
  repo,
  mode,
  filter,
  onApply,
  onClose,
}: {
  repo: RepoState;
  mode: Mode;
  filter: GraphFilter;
  onApply: (filter: GraphFilter) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [show, setShow] = useState(filter.show);
  const [chosen, setChosen] = useState(filter.refs);
  const [firstParent, setFirstParent] = useState(filter.firstParent);
  const [search, setSearch] = useState('');
  const hasCurrent = currentRefs(repo).length > 0;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLInputElement>('input:checked')?.focus();
    return () => {
      if (element.open && typeof element.close === 'function') element.close();
    };
  }, []);

  const order: Record<Ref['kind'], number> = { local: 0, remote: 1, tag: 2 };
  const all = [...repo.refs].sort((a, b) => order[a.kind] - order[b.kind]);
  const text = search.trim().toLowerCase();
  const found = all.filter((ref) => !text || ref.name.toLowerCase().includes(text));
  const visible = new Set(found.map((ref) => ref.fullName));
  // Something chosen may be gone by now.
  const picked = chosen.filter((name) => all.some((ref) => ref.fullName === name));
  const tooMany = show === 'chosen' && picked.length > MAX_CHOSEN;
  const nothing = show === 'chosen' && picked.length === 0;

  /** A modal dialog keeps the focus inside, so it closes before the button gets it back. */
  const leave = (then: () => void) => {
    if (typeof dialog.current!.close === 'function') dialog.current!.close();
    then();
  };

  const choices = [
    { value: 'all', label: 'All branches and tags' },
    { value: 'current', label: 'The current branch and its remote branch' },
    { value: 'chosen', label: 'Branches and tags that I choose' },
  ] as const;

  return (
    <dialog
      ref={dialog}
      className="operation-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        leave(onClose);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          leave(onClose);
        }
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!tooMany && !nothing) leave(() => onApply({ show, refs: show === 'chosen' ? picked : [], firstParent }));
        }}
      >
        <h1 id={`${id}-title`}>Which history to show</h1>
        <div className="dialog-body">
          <fieldset className="filter-kinds">
            <legend className="visually-hidden">Show</legend>
            {choices.map(({ value, label }) => (
              <label key={value} className="checkbox">
                <input
                  type="radio"
                  name={`${id}-show`}
                  value={value}
                  checked={show === value}
                  disabled={value === 'current' && !hasCurrent}
                  onChange={() => setShow(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>
          {!hasCurrent && <p className="hint">You aren’t on a branch, so there’s no current one.</p>}
          {show === 'chosen' && (
            <>
              {all.length > FILTER_FROM && (
                <input
                  type="search"
                  aria-label="Filter branches and tags"
                  placeholder="Filter branches and tags"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    // Enter would apply the dialog while the search is still being typed.
                    if (event.key === 'Enter') event.preventDefault();
                  }}
                />
              )}
              <ChoiceList
                label="Branches and tags"
                items={found.map((ref) => ({ id: ref.fullName, name: ref.name, detail: DETAIL[ref.kind] }))}
                chosen={picked.filter((name) => visible.has(name))}
                // Ticks that the search hides stay.
                onChange={(next) => setChosen([...picked.filter((name) => !visible.has(name)), ...next])}
              />
              <p className="hint" role="status">
                {tooMany ? `Choose at most ${MAX_CHOSEN}. You chose ${picked.length}.` : nothing ? 'Choose at least one.' : `${picked.length} chosen`}
              </p>
            </>
          )}
          {mode === 'expert' && (
            <label className="checkbox" title="Leaves out commits that came in through merges (first parent only)">
              <input type="checkbox" checked={firstParent} onChange={(event) => setFirstParent(event.target.checked)} />
              Main line only
            </label>
          )}
        </div>
        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={() => leave(onClose)}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={tooMany || nothing}>
            <Icon name="code:filter" />
            Show
          </button>
        </div>
      </form>
    </dialog>
  );
}
