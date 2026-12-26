import { useId, useMemo, useState } from 'react';
import type { CompareTarget } from '../../../src/shared/protocol';
import type { CommitPage, Comparison, Ref, RepoState } from '../../../src/shared/types';
import { currentVersion, plural, timeAgo, versionName } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { Count } from './Count';
import { FileList } from './FileList';
import { Icon, IconButton } from './Icon';
import { RewriteSection } from './RewriteList';

const GROUPS: readonly (readonly [Ref['kind'], string])[] = [
  ['local', 'Your branches'],
  ['remote', 'On the remote'],
  ['tag', 'Tags'],
];

/** A tab that shows what one branch, tag or commit has that another one doesn’t. */
export function Compare({ repo, target }: { repo: RepoState; target: CompareTarget }) {
  const [{ left, right }, setVersions] = useState(target);
  if (repo.root !== target.root) {
    return <p className="empty">This is about another repository. Choose that one in the sidebar to go on.</p>;
  }
  return (
    <main className="compare-view">
      <header className="compare-header">
        <h1>
          <Icon name="code:git-compare" />
          Compare
        </h1>
        <div className="compare-choice">
          <Version label="What’s new in" value={right} refs={repo.refs} onChange={(next) => setVersions({ ...target, left, right: next })} />
          <IconButton icon="code:arrow-swap" label="Swap" onClick={() => setVersions({ ...target, left: right, right: left })} />
          <Version label="Compared with" value={left} refs={repo.refs} onChange={(next) => setVersions({ ...target, left: next, right })} />
        </div>
      </header>
      {left === right ? (
        <p className="empty">Choose two different versions to compare.</p>
      ) : (
        <Differences key={`${left} ${right}`} repo={repo} left={left} right={right} commits={target.commits ?? false} />
      )}
    </main>
  );
}

function Version({ label, value, refs, onChange }: { label: string; value: string; refs: Ref[]; onChange: (value: string) => void }) {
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

function Differences({ repo, left, right, commits }: { repo: RepoState; left: string; right: string; commits: boolean }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const [whole, setWhole] = useState(false);
  // Only moving a branch changes the answer, not every edited file.
  const tips = useMemo(() => JSON.stringify(repo.refs.map((ref) => [ref.fullName, ref.oid])), [repo.refs]);
  const { value, error } = useLoaded<Comparison>(() => client.request('getComparison', { left, right, whole }), left, right, whole, tips);
  if (error) return <p className="empty">{error}</p>;
  if (!value) return <p className="empty">Comparing…</p>;
  const names = { left: versionName(left), right: versionName(right) };
  const { onlyLeft, onlyRight, files, related } = value;
  const branch = repo.refs.find((ref) => ref.fullName === right && ref.kind !== 'tag');
  const canMerge = branch !== undefined && left === currentVersion(repo.head) && repo.head.branch !== null && onlyRight.total > 0;
  const canSavePatch = related && onlyRight.total > 0;
  const canCopy = left === currentVersion(repo.head) && onlyRight.items.some(({ parents }) => parents.length < 2);
  return (
    <div className="compare-body">
      <p>{describe(names, onlyRight.total, onlyLeft.total, related)}</p>
      {(canMerge || canCopy || canSavePatch) && (
        <div className="button-row">
          {canMerge && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void start({ type: 'merge', source: branch.name, strategy: 'auto' })}
            >
              <Icon name="merge" />
              Merge {names.right} into {names.left}
            </button>
          )}
          {canCopy && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                void start(
                  { type: 'copyCommits', commits: [] },
                  { commits: onlyRight.items, more: onlyRight.total - onlyRight.items.length },
                )
              }
            >
              <Icon name="copy-commit" />
              Copy commits to {names.left}
            </button>
          )}
          {canSavePatch && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              title="A file that someone else can add to their copy of the project"
              onClick={() =>
                void client.request('savePatch', { source: { last: value.right.oid, after: value.left.oid } }).catch(report)
              }
            >
              <Icon name="code:export" />
              Save {plural(onlyRight.total, 'commit')} as a patch
            </button>
          )}
        </div>
      )}
      {onlyRight.total > 0 && onlyLeft.total > 0 && <RewriteSection left={left} right={right} names={names} refs={repo.refs} open={commits} />}
      <Commits title={`Only in ${names.right}`} page={onlyRight} open={!commits} />
      <Commits title={`Only in ${names.left}`} page={onlyLeft} />
      <section aria-label="Files">
        <div className="title-row">
          <h2>
            Files
            <Count value={files.length} />
          </h2>
          {related && (
            <div className="mode-switch" role="group" aria-label="Which differences">
              <button type="button" aria-pressed={!whole} onClick={() => setWhole(false)}>
                Changed in {names.right}
              </button>
              <button type="button" aria-pressed={whole} onClick={() => setWhole(true)}>
                Every difference
              </button>
            </div>
          )}
        </div>
        <p className="hint">
          {whole || !related
            ? `Everything that would change if ${names.left} became ${names.right}.`
            : `What ${names.right} changed since it split from ${names.left}. A pull request shows the same.`}
        </p>
        {files.length === 0 ? (
          <p className="hint">No file is different.</p>
        ) : (
          <FileList
            label="Files that are different"
            files={files}
            disabled={busy}
            onOpen={(file) =>
              void client.request('openDiff', {
                path: file.path,
                commit: value.right.oid,
                from: value.from,
                ...(file.origPath ? { origPath: file.origPath } : {}),
              })
            }
            actions={[
              {
                icon: 'code:insert',
                verb: `From ${names.right}, get`,
                run: (file) => void start({ type: 'takeVersion', commit: value.right.oid, paths: [file.path] }),
                applies: (file) => file.kind !== 'deleted',
              },
            ]}
          />
        )}
      </section>
    </div>
  );
}

function describe(names: { left: string; right: string }, more: number, missing: number, related: boolean): string {
  if (!related) return `${names.right} and ${names.left} have no history in common.`;
  if (more === 0 && missing === 0) return `${names.right} and ${names.left} have the same commits.`;
  if (more === 0) return `${names.right} has nothing that ${names.left} doesn’t. It’s ${plural(missing, 'commit')} behind.`;
  const has = `${names.right} has ${plural(more, 'commit')} that ${names.left} doesn’t`;
  return missing === 0 ? `${has}, and nothing is missing in it.` : `${has}, and is missing ${plural(missing, 'commit')} from there.`;
}

function Commits({ title, page: { items, total }, open = false }: { title: string; page: CommitPage; open?: boolean }) {
  const client = useClient();
  if (total === 0) return null;
  return (
    <details open={open}>
      <summary>
        {title}
        <Count value={total} />
      </summary>
      <ul className="file-list" aria-label={title}>
        {items.map((commit) => (
          <li key={commit.oid} className="row">
            <button
              type="button"
              className="row-main"
              title="Show in the graph"
              onClick={() => void client.request('openGraph', { target: { commit: commit.oid } })}
            >
              <Icon name="commit" />
              <span className="row-name">{commit.subject || '(no message)'}</span>
              <span className="row-detail">
                {commit.author}, {timeAgo(commit.date)}
              </span>
            </button>
          </li>
        ))}
        {total > items.length && <li className="hint">and {total - items.length} more</li>}
      </ul>
    </details>
  );
}
