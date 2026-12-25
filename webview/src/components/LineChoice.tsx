import { type ChangeEvent, useEffect, useRef } from 'react';
import type { DiffHunk, DiffLine } from '../../../src/shared/types';
import { plural } from '../lib/format';

/** The changes in a file, with a box to tick for each line. Lines are counted through all hunks. */
export function LineChoice({
  hunks,
  chosen,
  onChange,
}: {
  hunks: readonly DiffHunk[];
  chosen: ReadonlySet<number>;
  onChange: (chosen: ReadonlySet<number>) => void;
}) {
  const last = useRef<number | null>(null);
  const all = hunks.flatMap((hunk) => hunk.lines);
  const windows = all.filter((line) => line.text.endsWith('\r')).length;
  const mixedEndings = windows > 0 && windows < all.length;

  const choose = (indexes: number[], yes: boolean) => {
    const next = new Set(chosen);
    for (const index of indexes) {
      if (yes) next.add(index);
      else next.delete(index);
    }
    onChange(next);
  };
  const toggle = (index: number, event: ChangeEvent<HTMLInputElement>) => {
    const range = (event.nativeEvent as MouseEvent).shiftKey && last.current !== null;
    const [from, to] = range ? [last.current!, index].sort((a, b) => a - b) : [index, index];
    const between = all.flatMap((line, at) => (at >= from! && at <= to! && line.kind !== 'context' ? [at] : []));
    choose(between, event.target.checked);
    last.current = index;
  };

  let first = 0;
  return (
    <div className="hunks">
      {hunks.map((hunk, number) => {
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
