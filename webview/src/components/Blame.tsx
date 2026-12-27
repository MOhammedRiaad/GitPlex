import { type CSSProperties, memo, useCallback, useMemo, useState } from 'react';
import type { BlameTarget } from '../../../src/shared/protocol';
import type { Blame as BlameResult, BlameBlock, CommitSummary, FileVersion, RepoState } from '../../../src/shared/types';
import { fullDate, plural, shortVersion, splitPath, timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { Avatar } from './Avatar';
import { Icon } from './Icon';

/** A version of the file, and the commit that came right after it. */
interface Step extends FileVersion {
  before: string;
}

/** A tab for one file, with who changed each line last. */
export function Blame({ repo, target }: { repo: RepoState; target: BlameTarget }) {
  // Where the user went back to, one step at a time.
  const [steps, setSteps] = useState<Step[]>([]);
  if (repo.root !== target.root) {
    return <p className="empty">This file is in another repository. Choose that one in the sidebar to go on.</p>;
  }
  const step = steps.at(-1);
  const { path, commit } = step ?? { path: target.path, commit: null };
  const { name, folder } = splitPath(path);
  return (
    <main className="blame-view">
      <header className="lines-header">
        <h1 title={path}>
          <Icon name="code:person" />
          {name}
          {folder && <span className="hint">{folder}</span>}
        </h1>
        {step && (
          <div className="button-row blame-step">
            <span className="hint">
              Before “{step.before}”, at {shortVersion(step.commit)}
            </span>
            <button type="button" className="link" onClick={() => setSteps(steps.slice(0, -1))}>
              <Icon name="code:arrow-left" />
              Back
            </button>
          </div>
        )}
      </header>
      <Version
        key={`${commit}:${path}`}
        path={path}
        commit={commit}
        // An old version never changes.
        reason={commit ? null : repo}
        onStep={(next) => setSteps([...steps, next])}
      />
    </main>
  );
}

function Version({
  path,
  commit,
  reason,
  onStep,
}: {
  path: string;
  commit: string | null;
  reason: unknown;
  onStep: (step: Step) => void;
}) {
  const client = useClient();
  const [skip, setSkip] = useState(true);
  const { value: blame, error } = useLoaded<BlameResult>(() => client.request('getBlame', { path, commit, ...(skip ? {} : { skip }) }), reason, skip);
  const [selected, setSelected] = useState<number | null>(null);
  const toggleSelect = useCallback((first: number) => {
    setSelected((prev) => (prev === first ? null : first));
  }, []);
  const dateRange = useMemo(() => {
    if (!blame || blame.status !== 'lines') return { oldest: 0, newest: 0 };
    let oldest = Infinity;
    let newest = -Infinity;
    for (const c of Object.values(blame.commits)) {
      if (c.date < oldest) oldest = c.date;
      if (c.date > newest) newest = c.date;
    }
    return oldest === Infinity ? { oldest: 0, newest: 0 } : { oldest, newest };
  }, [blame]);

  if (error) return <p role="alert" className="empty">{error}</p>;
  if (!blame) return <p role="status" className="empty">Loading…</p>;
  if (blame.status === 'unsupported') return <p className="empty">{blame.reason}</p>;
  const { blocks, commits, skips } = blame;
  const block = blocks.find(({ first }) => first === selected) ?? null;
  const { oldest, newest } = dateRange;
  // Between 0 for the oldest change in this file and 1 for the newest.
  const freshness = (date: number) => (newest === oldest ? 1 : (date - oldest) / (newest - oldest));
  return (
    <>
      {skips !== undefined && (
        <div className="blame-skips">
          <label className="checkbox">
            <input type="checkbox" checked={skip} onChange={(event) => setSkip(event.target.checked)} />
            Skip commits that only changed the formatting
          </label>
          {skips === 'broken' && <p className="hint">Git can’t read the project’s list of them, so this shows every commit. It needs one full commit ID on each line.</p>}
        </div>
      )}
      <Actions block={block} commit={block?.commit ? commits[block.commit]! : null} onStep={onStep} />
      <ol className="blame-blocks">
        {blocks.map((item) => {
          const by = item.commit ? commits[item.commit]! : null;
          return (
            <BlameBlockRow
              key={item.first}
              item={item}
              by={by}
              isSelected={item === block}
              isRelated={Boolean(block?.commit && item.commit === block.commit)}
              freshPercent={Math.round(15 + 85 * (by ? freshness(by.date) : 1))}
              onToggle={toggleSelect}
            />
          );
        })}
      </ol>
    </>
  );
}

const BlameBlockRow = memo(function BlameBlockRow({
  item,
  by,
  isSelected,
  isRelated,
  freshPercent,
  onToggle,
}: {
  item: BlameBlock;
  by: Omit<CommitSummary, 'parents'> | null;
  isSelected: boolean;
  isRelated: boolean;
  freshPercent: number;
  onToggle: (first: number) => void;
}) {
  return (
    <li
      className={`blame-block${isSelected ? ' selected' : ''}${isRelated ? ' related' : ''}`}
      style={
        {
          '--fresh': `${freshPercent}%`,
          containIntrinsicSize: `auto ${item.lines.length * 1.45}em`,
        } as CSSProperties
      }
    >
      <button
        type="button"
        className="blame-by"
        aria-pressed={isSelected}
        title={by ? `${by.subject}\n${by.author}, ${fullDate(by.date)}` : 'Not committed yet'}
        onClick={() => onToggle(item.first)}
      >
        <span className="visually-hidden">{describeLines(item)}:</span>{' '}
        <span className="ellipsis">{by ? by.subject || '(no message)' : 'Not committed yet'}</span>{' '}
        {by && (
          <span className="hint ellipsis">
            {by.author}, {timeAgo(by.date)}
          </span>
        )}
      </button>
      <ol className="blame-lines">
        {item.lines.map((line, index) => (
          <li key={index}>
            <span className="line-number">{item.first + index}</span>
            <code>{line}</code>
          </li>
        ))}
      </ol>
    </li>
  );
});

function describeLines({ first, lines }: BlameBlock): string {
  return lines.length === 1 ? `Line ${first}` : `Lines ${first} to ${first + lines.length - 1}`;
}

function Actions({
  block,
  commit,
  onStep,
}: {
  block: BlameBlock | null;
  commit: Omit<CommitSummary, 'parents'> | null;
  onStep: (step: Step) => void;
}) {
  const client = useClient();
  const { report, start, busy } = useOperations();
  if (!block) {
    return (
      <div className="lines-toolbar">
        <p className="hint">Choose a change on the left to find out more. The stronger its bar, the newer the change.</p>
      </div>
    );
  }
  const { original, previous, lines } = block;
  const open = (target: Parameters<typeof client.request<'openGraph'>>[1]['target']) =>
    void client.request('openGraph', target ? { target } : {}).catch(report);
  return (
    <div className="lines-toolbar" role="group" aria-label="About this change">
      <p className="blame-about">
        {commit ? (
          <>
            <Avatar name={commit.author} email={commit.email} />
            <span>
              <strong>{commit.subject || '(no message)'}</strong>{' '}
              <span className="hint">
                {commit.author}, {fullDate(commit.date)}
              </span>
            </span>
          </>
        ) : (
          <strong>{describeLines(block)} {lines.length === 1 ? 'isn’t' : 'aren’t'} committed yet.</strong>
        )}
      </p>
      {commit && (
        <>
          <button type="button" className="secondary" onClick={() => open({ commit: commit.oid })}>
            <Icon name="graph" />
            Show in the graph
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              open({ lines: { path: original.path, commit: commit.oid, from: original.first, to: original.first + lines.length - 1 } })
            }
          >
            <Icon name="code:history" />
            History of {plural(lines.length, 'line')}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            title="For a commit that only changed the formatting. Its lines then show who wrote them before."
            onClick={() => void start({ type: 'skipInBlame', commit: commit.oid })}
          >
            <Icon name="code:debug-step-over" />
            Skip this commit
          </button>
        </>
      )}
      {previous ? (
        <button
          type="button"
          className="secondary"
          onClick={() => onStep({ ...previous, before: commit?.subject || 'your changes' })}
        >
          <Icon name="code:arrow-left" />
          File before this change
        </button>
      ) : (
        commit && <p className="hint">The file started with this commit.</p>
      )}
    </div>
  );
}
