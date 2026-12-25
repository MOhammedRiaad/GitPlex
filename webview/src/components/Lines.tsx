import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import type { LinesTarget } from '../../../src/shared/protocol';
import type { DiffHunk, DiffLine, FileDiff, LineSide, Mode, RepoState } from '../../../src/shared/types';
import { plural, splitPath } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { Icon } from './Icon';

const SIDES: { side: LineSide; label: string }[] = [
  { side: 'unstaged', label: 'Not staged' },
  { side: 'staged', label: 'Staged' },
];

/** A tab for one file, to stage, unstage or discard single lines. */
export function Lines({ repo, mode, target }: { repo: RepoState; mode: Mode; target: LinesTarget }) {
  const [side, setSide] = useState(target.side);
  if (repo.root !== target.root) {
    return <p className="empty">This file is in another repository. Choose that one in the sidebar to go on.</p>;
  }
  const { name, folder } = splitPath(target.path);
  const isChanged = (which: LineSide) => repo[which].some((file) => file.path === target.path);
  return (
    <main className="lines-view">
      <header className="lines-header">
        <h1 title={target.path}>
          <Icon name="choose-lines" />
          {name}
          {folder && <span className="hint">{folder}</span>}
        </h1>
        <div className="mode-switch" role="group" aria-label="Which changes">
          {SIDES.map((item) => (
            <button
              key={item.side}
              type="button"
              aria-pressed={side === item.side}
              disabled={side !== item.side && !isChanged(item.side)}
              onClick={() => setSide(item.side)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>
      <Changes key={side} repo={repo} path={target.path} side={side} beginner={mode === 'beginner'} />
    </main>
  );
}

function Changes({ repo, path, side, beginner }: { repo: RepoState; path: string; side: LineSide; beginner: boolean }) {
  const client = useClient();
  const { value: diff, error } = useLoaded<FileDiff>(() => client.request('getFileDiff', { path, side }), repo);
  if (error) return <p className="empty">{error}</p>;
  if (!diff) return <p className="empty">Loading…</p>;
  switch (diff.status) {
    case 'none':
      return (
        <p className="empty">
          {side === 'staged' ? 'Nothing in this file is staged.' : 'Nothing is left to stage in this file.'}
        </p>
      );
    case 'unsupported':
      return <p className="empty">{diff.reason}</p>;
    case 'lines':
      // The ID changes with the content, and then the lines that were chosen mean something else.
      return <Chooser key={diff.id} diff={diff} path={path} side={side} beginner={beginner} />;
  }
}

function Chooser({
  diff,
  path,
  side,
  beginner,
}: {
  diff: Extract<FileDiff, { status: 'lines' }>;
  path: string;
  side: LineSide;
  beginner: boolean;
}) {
  const { start, busy } = useOperations();
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const last = useRef<number | null>(null);
  const all = diff.hunks.flatMap((hunk) => hunk.lines);
  const windows = all.filter((line) => line.text.endsWith('\r')).length;
  const mixedEndings = windows > 0 && windows < all.length;

  const choose = (indexes: number[], yes: boolean) => {
    const next = new Set(chosen);
    for (const index of indexes) {
      if (yes) next.add(index);
      else next.delete(index);
    }
    setChosen(next);
  };
  const toggle = (index: number, event: ChangeEvent<HTMLInputElement>) => {
    const range = (event.nativeEvent as MouseEvent).shiftKey && last.current !== null;
    const [from, to] = range ? [last.current!, index].sort((a, b) => a - b) : [index, index];
    const between = all.flatMap((line, at) => (at >= from! && at <= to! && line.kind !== 'context' ? [at] : []));
    choose(between, event.target.checked);
    last.current = index;
  };
  const run = (type: 'stageLines' | 'unstageLines' | 'discardLines') =>
    void start({ type, path, diff: diff.id, lines: [...chosen].sort((a, b) => a - b) });

  const amount = chosen.size > 0 ? plural(chosen.size, 'line') : 'lines';
  let first = 0;
  return (
    <>
      <div className="lines-toolbar">
        <button
          type="button"
          className="primary"
          disabled={busy || chosen.size === 0}
          onClick={() => run(side === 'staged' ? 'unstageLines' : 'stageLines')}
        >
          <Icon name={side === 'staged' ? 'code:remove' : 'code:add'} />
          {side === 'staged' ? 'Unstage' : 'Stage'} {amount}
        </button>
        {side === 'unstaged' && (
          <button
            type="button"
            className="secondary"
            disabled={busy || chosen.size === 0}
            onClick={() => run('discardLines')}
          >
            <Icon name="discard-changes" />
            Discard {amount}
          </button>
        )}
        <p className="hint">
          {beginner
            ? `Choose the lines to ${side === 'staged' ? 'leave out of' : 'put in'} your next commit. Hold Shift to choose everything in between.`
            : 'Hold Shift to choose everything in between.'}
        </p>
      </div>
      <div className="hunks">
        {diff.hunks.map((hunk, number) => {
          const start = first;
          first += hunk.lines.length;
          return (
            <Hunk
              key={start}
              hunk={hunk}
              name={`part ${number + 1}`}
              first={start}
              chosen={chosen}
              mixedEndings={mixedEndings}
              onToggle={toggle}
              onChoose={choose}
            />
          );
        })}
      </div>
    </>
  );
}

function Hunk({
  hunk,
  name,
  first,
  chosen,
  mixedEndings,
  onToggle,
  onChoose,
}: {
  hunk: DiffHunk;
  name: string;
  first: number;
  chosen: ReadonlySet<number>;
  mixedEndings: boolean;
  onToggle: (index: number, event: ChangeEvent<HTMLInputElement>) => void;
  onChoose: (indexes: number[], yes: boolean) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  const changed = hunk.lines.flatMap((line, index) => (line.kind === 'context' ? [] : [first + index]));
  const picked = changed.filter((index) => chosen.has(index)).length;
  useEffect(() => {
    box.current!.indeterminate = picked > 0 && picked < changed.length;
  }, [picked, changed.length]);
  return (
    <section className="hunk" aria-label={`Changes, ${name}`}>
      <label className="hunk-header">
        <input
          ref={box}
          type="checkbox"
          checked={picked === changed.length}
          onChange={(event) => onChoose(changed, event.target.checked)}
          aria-label={`Choose all of ${name}`}
        />
        <span>{plural(changed.length, 'changed line')}</span>
        {hunk.heading && <code className="hint ellipsis">{hunk.heading}</code>}
      </label>
      {hunk.lines.map((line, index) => (
        <Line
          key={first + index}
          line={line}
          chosen={chosen.has(first + index)}
          showEnding={mixedEndings}
          onToggle={(event) => onToggle(first + index, event)}
        />
      ))}
    </section>
  );
}

function Line({
  line,
  chosen,
  showEnding,
  onToggle,
}: {
  line: DiffLine;
  chosen: boolean;
  showEnding: boolean;
  onToggle: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const { kind, oldLine, newLine } = line;
  const windows = line.text.endsWith('\r');
  const text = windows ? line.text.slice(0, -1) : line.text;
  const content = (
    <>
      <span className="line-number">{oldLine}</span>
      <span className="line-number">{newLine}</span>
      <span className="line-mark">{kind === 'added' ? '+' : kind === 'deleted' ? '−' : ''}</span>
      <code>
        {text}
        {windows && showEnding && (
          <span className="line-ending" title="Windows line ending">
            CR
          </span>
        )}
      </code>
    </>
  );
  if (kind === 'context') {
    return (
      <div className="diff-line">
        <span />
        {content}
      </div>
    );
  }
  const label = `${kind === 'added' ? 'Added' : 'Deleted'} line ${newLine ?? oldLine}: ${text}`;
  return (
    <label className={`diff-line diff-${kind}${chosen ? ' chosen' : ''}`}>
      <input type="checkbox" checked={chosen} onChange={onToggle} aria-label={label} />
      {content}
    </label>
  );
}
