import { useMemo, useState } from 'react';
import type { RepoState } from '../../../src/shared/types';
import { tagAction } from '../lib/branchActions';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { Count } from './Count';
import { Icon, IconButton } from './Icon';

const FILTER_FROM = 8;
/** Some projects have thousands. The filter finds the others. */
const MAX_SHOWN = 50;
const TAG_COLLATOR = new Intl.Collator('en', { numeric: true });

/** Tags, with the highest version first. New ones start from a commit in the graph. */
export function Tags({ repo }: { repo: RepoState }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const [filter, setFilter] = useState('');
  const sorted = useMemo(
    () => repo.refs.filter((ref) => ref.kind === 'tag').sort((a, b) => TAG_COLLATOR.compare(b.name, a.name)),
    [repo.refs],
  );
  const found = useMemo(() => {
    const text = filter.trim().toLowerCase();
    return text ? sorted.filter((ref) => ref.name.toLowerCase().includes(text)) : sorted;
  }, [sorted, filter]);
  if (sorted.length === 0) return null;
  const all = sorted;
  const hasRemote = repo.remotes.length > 0;
  return (
    <section aria-label="Tags">
      <details>
        <summary>
          <h2 className="summary-title">
            Tags
            <Count value={all.length} />
          </h2>
        </summary>
        {hasRemote && all.length > 1 && (
          <button type="button" className="link" disabled={busy} onClick={() => void start({ type: 'pushAllTags' })}>
            <Icon name="push" />
            Push all tags
          </button>
        )}
        {all.length > FILTER_FROM && (
          <input
            type="search"
            aria-label="Filter tags"
            placeholder="Filter tags"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        <ul className="file-list" aria-label="Tags">
          {found.slice(0, MAX_SHOWN).map((ref) => {
            const { fullName, name, oid } = ref;
            return (
              <li key={fullName} className="row">
                <button
                  type="button"
                  className="row-main"
                  title={`Show ${name} in the graph`}
                  onClick={() => void client.request('openGraph', { target: { commit: oid } })}
                >
                  <Icon name="code:tag" />
                  <span className="row-name">{name}</span>
                </button>
                <span className="row-actions">
                  <IconButton
                    icon="code:list-unordered"
                    label={`What’s new in ${name}`}
                    onClick={() => void client.request('openWhatsNew', { tag: name }).catch(report)}
                  />
                  {hasRemote && (
                    <IconButton
                      icon="push"
                      label={`Push ${name}`}
                      disabled={busy}
                      onClick={() => void start({ type: 'pushTag', tag: name })}
                    />
                  )}
                  <IconButton
                    icon="code:edit"
                    label={`Rename ${name}`}
                    disabled={busy}
                    onClick={() => void start({ type: 'renameTag', tag: name, to: name, ...(hasRemote ? { onRemote: false } : {}) })}
                  />
                  <IconButton
                    icon="code:trash"
                    label={`Delete ${name}`}
                    disabled={busy}
                    onClick={() => tagAction('delete').run({ repo, tag: ref }, { client, start, report })}
                  />
                </span>
              </li>
            );
          })}
        </ul>
        {found.length === 0 && <p className="hint">No tag matches “{filter}”.</p>}
        {found.length > MAX_SHOWN && (
          <p className="hint">These are the first {MAX_SHOWN}. Use the filter to find others.</p>
        )}
      </details>
    </section>
  );
}
