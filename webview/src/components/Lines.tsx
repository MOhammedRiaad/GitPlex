import { useState } from 'react';
import type { LinesTarget } from '../../../src/shared/protocol';
import type { FileDiff, LineSide, Mode, RepoState } from '../../../src/shared/types';
import { plural, splitPath } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { Icon } from './Icon';
import { LineChoice } from './LineChoice';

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
  if (error) return <p role="alert" className="empty">{error}</p>;
  if (!diff) return <p role="status" className="empty">Loading…</p>;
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
  const run = (type: 'stageLines' | 'unstageLines' | 'discardLines') =>
    void start({ type, path, diff: diff.id, lines: [...chosen].sort((a, b) => a - b) });

  const amount = chosen.size > 0 ? plural(chosen.size, 'line') : 'lines';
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
      <LineChoice hunks={diff.hunks} chosen={chosen} onChange={setChosen} />
    </>
  );
}
