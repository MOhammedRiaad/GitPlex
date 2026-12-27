import { type ReactNode, useId, useState } from 'react';
import type { FileChange, OperationRequest } from '../../../src/shared/types';
import { plural } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { FileChoice, withFile } from './FileChoice';
import { Icon } from './Icon';
import { LineChoice } from './LineChoice';

type Split = Extract<OperationRequest, { type: 'splitCommit' }>;

/** Chooses what goes in the first of two commits: whole files, or some of their lines. */
export function SplitForm({
  operation,
  files,
  onChange,
}: {
  operation: Split;
  files: readonly FileChange[];
  onChange: (operation: Split) => void;
}) {
  const only = files.length === 1 ? files[0]!.path : null;
  const [open, setOpen] = useState(only);
  const panel = useId();
  const parts = new Map(operation.lines?.map((part) => [part.path, part]));

  /** Changes one file: all of it, none of it, or some lines. */
  const set = (path: string, what: 'all' | 'none' | { diff: string; lines: number[] }) => {
    const { lines = [], ...rest } = operation;
    const others = lines.filter((part) => part.path !== path);
    const next = typeof what === 'string' ? others : [...others, { path, ...what }];
    onChange({
      ...rest,
      paths: withFile(files, operation.paths, path, what !== 'none'),
      ...(next.length > 0 ? { lines: next } : {}),
    });
  };

  const choice = open !== null && (
    <FileLines
      key={open}
      id={panel}
      commit={operation.commit}
      path={open}
      chosen={parts.get(open)?.lines ?? (operation.paths.includes(open) ? 'all' : 'none')}
      onChange={(what) => set(open, what)}
    />
  );
  if (only !== null) return choice;
  return (
    <>
      <FileChoice
        label="Files for the first commit"
        files={files}
        chosen={operation.paths}
        partly={new Map([...parts].map(([path, { lines }]) => [path, `only ${plural(lines.length, 'line')}`]))}
        onToggle={(path, yes) => set(path, yes ? 'all' : 'none')}
        extra={({ path }) => (
          <button
            type="button"
            className="link"
            aria-expanded={open === path}
            aria-controls={open === path ? panel : undefined}
            onClick={() => setOpen(open === path ? null : path)}
          >
            Choose lines{' '}
            <span className="visually-hidden">of {path}</span>
          </button>
        )}
      />
      {choice}
    </>
  );
}

function FileLines({
  id,
  commit,
  path,
  chosen,
  onChange,
}: {
  id: string;
  commit: string;
  path: string;
  chosen: readonly number[] | 'all' | 'none';
  onChange: (what: 'all' | 'none' | { diff: string; lines: number[] }) => void;
}) {
  const client = useClient();
  const heading = useId();
  const { value: diff, error } = useLoaded(() => client.request('getCommitDiff', { commit, path }), commit, path);

  let content: ReactNode;
  if (error) content = <Problem alert>{error}</Problem>;
  else if (!diff) content = <p role="status" className="hint">Loading…</p>;
  else if (diff.status !== 'lines') {
    content = <Problem>{diff.status === 'none' ? 'This file isn’t in the commit.' : diff.reason}</Problem>;
  } else {
    const all = diff.hunks.flatMap((hunk) => hunk.lines).flatMap((line, index) => (line.kind === 'context' ? [] : [index]));
    const ticked = new Set(chosen === 'all' ? all : chosen === 'none' ? [] : chosen);
    content = (
      <div className="split-lines" tabIndex={0} role="region" aria-labelledby={heading}>
        <LineChoice
          hunks={diff.hunks}
          chosen={ticked}
          onChange={(next) =>
            onChange(
              next.size === 0
                ? 'none'
                : next.size === all.length
                  ? 'all'
                  : { diff: diff.id, lines: [...next].sort((a, b) => a - b) },
            )
          }
        />
      </div>
    );
  }
  return (
    <section id={id}>
      <h2 id={heading}>Lines of {path} for the first commit</h2>
      {content}
    </section>
  );
}

function Problem({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return (
    <p role={alert ? 'alert' : 'status'} className="message message-info">
      <Icon name="code:info" />
      <span>{children}</span>
    </p>
  );
}
