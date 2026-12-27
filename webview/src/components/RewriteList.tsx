import { useMemo, useState } from 'react';
import type { CommitSummary, Ref, Rewrite, RewritePair, RewritePart } from '../../../src/shared/types';
import { plural, timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { Icon, type IconName } from './Icon';

const KINDS: Record<RewritePair['kind'], { icon: IconName; label: string; about: string }> = {
  changed: { icon: 'code:diff-modified', label: 'Changed', about: 'It does something else now, or has another message.' },
  added: { icon: 'code:diff-added', label: 'New', about: 'Only the newer version has it.' },
  gone: { icon: 'code:diff-removed', label: 'Gone', about: 'Only the older version has it. It may be part of another commit now.' },
  around: { icon: 'code:check', label: 'Same change', about: 'It does the same, in files that are different around it.' },
  same: { icon: 'code:check', label: 'Same', about: 'It does exactly the same.' },
};

/** Which commit of the older version became which one of the newer, and what’s different in it. */
export function RewriteList({ left, right, names, refs }: { left: string; right: string; names: { left: string; right: string }; refs: readonly Ref[] }) {
  const client = useClient();
  const tips = useMemo(() => JSON.stringify(refs.map((ref) => [ref.fullName, ref.oid])), [refs]);
  const { value, error } = useLoaded<Rewrite>(() => client.request('getRewrite', { left, right }), left, right, tips);
  if (error) return <p role="alert" className="hint">{error}</p>;
  if (!value) return <p role="status" className="hint">Comparing the commits…</p>;
  const { pairs, tooMany, merges, main } = value;
  if (tooMany !== null) {
    return <p className="hint">One of these has {tooMany} commits that the other doesn’t, which is too many to compare one by one. The files below still show what’s different.</p>;
  }
  const count = (...kinds: RewritePair['kind'][]) => pairs.filter(({ kind }) => kinds.includes(kind)).length;
  return (
    <>
      <p>{summary(count('changed'), count('added'), count('gone'), count('same', 'around'))}</p>
      {main && (
        <p className="hint">
          {names.right} also has {plural(main.commits, 'commit')} from a newer {main.name}, which {main.commits === 1 ? 'isn’t' : 'aren’t'} listed here.
        </p>
      )}
      {merges && <p className="hint">Merges can’t be compared like this, so they aren’t listed.</p>}
      <ul className="rewrite-list" aria-label="Commits side by side">
        {pairs.map((pair) => (
          <Pair key={`${pair.before?.oid} ${pair.after?.oid}`} pair={pair} />
        ))}
      </ul>
    </>
  );
}

function summary(changed: number, added: number, gone: number, same: number): string {
  if (changed + added + gone === 0) return same === 0 ? 'Neither has a commit of its own to compare.' : 'Every commit still does the same.';
  const parts = [changed > 0 && `${changed} changed`, added > 0 && `${added} new`, gone > 0 && `${gone} gone`, same > 0 && `${same} the same`].filter(Boolean);
  return `Of the commits, ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}.`;
}

function Pair({ pair: { kind, before, after, parts } }: { pair: RewritePair }) {
  const [open, setOpen] = useState(false);
  const { icon, label, about } = KINDS[kind];
  const commit = (after ?? before)!;
  const renamed = before && after && before.subject !== after.subject;
  return (
    <li className={`rewrite-pair rewrite-${kind}`}>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          <Icon name={icon} />
          <span className="rewrite-kind">{label}</span>
          <span className="row-name">{commit.subject || '(no message)'}</span>
          <span className="row-detail">
            {commit.author}, {timeAgo(commit.date)}
          </span>
        </summary>
        {open && (
          <div className="rewrite-body">
            <p className="hint">{about}</p>
            {renamed && <p className="hint">It was called “{before.subject || '(no message)'}”.</p>}
            {parts.map((part) => (
              <Part key={part.path ?? ''} part={part} />
            ))}
            <div className="button-row">
              {before && <ShowCommit commit={before} label={after ? 'Show the old one' : 'Show it in the graph'} />}
              {after && <ShowCommit commit={after} label={before ? 'Show the new one' : 'Show it in the graph'} />}
            </div>
          </div>
        )}
      </details>
    </li>
  );
}

function ShowCommit({ commit, label }: { commit: CommitSummary; label: string }) {
  const client = useClient();
  return (
    <button type="button" className="secondary" onClick={() => void client.request('openGraph', { target: { commit: commit.oid } })}>
      <Icon name="commit" />
      {label}
      <code>{commit.oid.slice(0, 7)}</code>
    </button>
  );
}

function Part({ part: { path, lines, more, binary } }: { part: RewritePart }) {
  const name = path ?? 'Message and author';
  const sides = (['before', 'after'] as const).map((side) => ({ side, own: lines.filter((line) => line.side === side) })).filter(({ own }) => own.length > 0);
  return (
    <section className="rewrite-part" aria-label={name}>
      <h3>{name}</h3>
      {binary && <p className="hint">The file has other content now. It has no lines to show.</p>}
      {sides.map(({ side, own }) => (
        <div key={side}>
          <p className="hint">{side === 'before' ? 'Only in the old one' : 'Only in the new one'}</p>
          <pre className="plan-todo plan-patch" tabIndex={0} role="region" aria-label={`${name}, only in the ${side === 'before' ? 'old' : 'new'} one`}>
            {own.map(({ text }, index) => (
              <span key={index} className={path === null ? undefined : text.startsWith('+') ? 'diff-added' : text.startsWith('-') ? 'diff-deleted' : undefined}>
                {text}
              </span>
            ))}
          </pre>
        </div>
      ))}
      {more > 0 && <p className="hint">and {plural(more, 'more line')}</p>}
    </section>
  );
}

/** Opened by hand, because it takes longer than the rest. */
export function RewriteSection({ open: start, ...props }: Parameters<typeof RewriteList>[0] & { open: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <details open={start} onToggle={(event) => event.target === event.currentTarget && setOpen(event.currentTarget.open)}>
      <summary>
        <h2 className="summary-title">Commits side by side</h2>
      </summary>
      <p className="hint">For two versions of the same work, for example after a rebase or a force push.</p>
      {open && <RewriteList {...props} />}
    </details>
  );
}
