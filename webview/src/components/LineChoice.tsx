import { type ChangeEvent, memo, useCallback, useEffect, useMemo, useRef } from 'react';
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
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const { all, mixedEndings, starts } = useMemo(() => {
    const flat: DiffLine[] = [];
    const offsets: number[] = [];
    let windows = 0;
    for (const hunk of hunks) {
      offsets.push(flat.length);
      for (const line of hunk.lines) {
        flat.push(line);
        if (line.text.endsWith('\r')) windows++;
      }
    }
    return { all: flat, mixedEndings: windows > 0 && windows < flat.length, starts: offsets };
  }, [hunks]);

  const choose = useCallback((indexes: number[], yes: boolean) => {
    const next = new Set(chosenRef.current);
    for (const index of indexes) {
      if (yes) next.add(index);
      else next.delete(index);
    }
    onChangeRef.current(next);
  }, []);

  const toggle = useCallback(
    (index: number, event: ChangeEvent<HTMLInputElement>) => {
      const range = (event.nativeEvent as MouseEvent).shiftKey && last.current !== null;
      const [from, to] = range ? (last.current! <= index ? [last.current!, index] : [index, last.current!]) : [index, index];
      const between: number[] = [];
      for (let at = from; at <= to; at++) {
        if (all[at]?.kind !== 'context') between.push(at);
      }
      choose(between, event.target.checked);
      last.current = index;
    },
    [all, choose],
  );

  return (
    <div className="hunks">
      {hunks.map((hunk, number) => {
        const start = starts[number]!;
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
  const changed = useMemo(
    () => hunk.lines.flatMap((line, index) => (line.kind === 'context' ? [] : [first + index])),
    [hunk.lines, first],
  );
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
          index={first + index}
          line={line}
          chosen={chosen.has(first + index)}
          showEnding={mixedEndings}
          onToggle={onToggle}
        />
      ))}
    </section>
  );
}

const Line = memo(function Line({
  index,
  line,
  chosen,
  showEnding,
  onToggle,
}: {
  index: number;
  line: DiffLine;
  chosen: boolean;
  showEnding: boolean;
  onToggle: (index: number, event: ChangeEvent<HTMLInputElement>) => void;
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
      <input type="checkbox" checked={chosen} onChange={(event) => onToggle(index, event)} aria-label={label} />
      {content}
    </label>
  );
});
