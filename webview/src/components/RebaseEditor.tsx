import { useEffect, useRef, useState } from 'react';
import type { CommitSummary, OperationRequest, RebaseAction, RebaseItem } from '../../../src/shared/types';
import { useClient } from '../lib/host';
import { IconButton } from './Icon';

type Rebase = Extract<OperationRequest, { type: 'rebase' }>;

const ACTIONS: [RebaseAction, string][] = [
  ['pick', 'Keep'],
  ['reword', 'Change message'],
  ['edit', 'Stop to change its files'],
  ['fixup', 'Combine with the one below'],
  ['squash', 'Combine and keep both messages'],
  ['drop', 'Remove'],
];

/** The commits to rewrite, newest on top like in the graph. The request has them oldest first. */
export function RebaseEditor({
  operation,
  commits,
  onChange,
}: {
  operation: Rebase;
  commits: readonly CommitSummary[];
  onChange: (operation: Rebase) => void;
}) {
  const client = useClient();
  const list = useRef<HTMLOListElement>(null);
  const [moved, setMoved] = useState<{ commit: string; button: 'up' | 'down' } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const { items } = operation;
  const subject = (oid: string) => commits.find((commit) => commit.oid === oid)?.subject || '(no message)';
  // Messages arrive later, so the request they belong to may have changed by then.
  const latest = useRef(operation);
  latest.current = operation;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Moving a row takes the focus off its button, and the button may be off now at the end of the list.
  useEffect(() => {
    if (!moved) return;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(moved.commit) : moved.commit.replace(/["\\]/g, '\\$&');
    const row = list.current?.querySelector(`[data-commit="${escaped}"]`);
    const buttons = row?.querySelectorAll<HTMLButtonElement>('.rebase-move button');
    const [preferred, other] = moved.button === 'up' ? [buttons?.[0], buttons?.[1]] : [buttons?.[1], buttons?.[0]];
    (preferred?.disabled ? other : preferred)?.focus();
  }, [moved]);

  const update = (commit: string, change: Partial<RebaseItem>) => {
    const { current } = latest;
    onChange({ ...current, items: current.items.map((item) => (item.commit === commit ? { ...item, ...change } : item)) });
  };
  const choose = (commit: string, action: RebaseAction) => {
    const item = items.find((candidate) => candidate.commit === commit)!;
    if (action !== 'reword' || item.message !== undefined) return update(commit, { action });
    update(commit, { action, message: subject(commit) });
    void client.request('getCommit', { oid: commit }).then(
      ({ subject: title, body }) => {
        if (!mounted.current) return;
        // Don't replace what was typed in the meantime.
        const now = latest.current.items.find((candidate) => candidate.commit === commit);
        if (body && now?.message === title) update(commit, { message: `${title}\n\n${body}` });
      },
      () => undefined,
    );
  };
  const move = (index: number, by: 1 | -1) => {
    const next = [...items];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item!);
    setMoved({ commit: item!.commit, button: by === 1 ? 'up' : 'down' });
    setAnnouncement(`${subject(item!.commit)} is now ${next.length - index - by} of ${next.length}.`);
    onChange({ ...operation, items: next });
  };

  return (
    <div className="field">
      <p className="hint">Newest on top. Move, change, combine, rename or remove commits.</p>
      <ol className="rebase-list" ref={list} aria-label="Commits, newest first">
        {items
          .map((item, index) => ({ item, index }))
          .reverse()
          .map(({ item, index }) => {
            const name = subject(item.commit);
            return (
              <li key={item.commit} data-commit={item.commit} className={`rebase-row action-${item.action}`}>
                <span className="rebase-move">
                  <IconButton
                    icon="code:chevron-up"
                    label={`Move ${name} up`}
                    disabled={index === items.length - 1}
                    onClick={() => move(index, 1)}
                  />
                  <IconButton
                    icon="code:chevron-down"
                    label={`Move ${name} down`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  />
                </span>
                <span className="rebase-subject" title={name}>
                  {name}
                </span>
                <select
                  aria-label={`What to do with ${name}`}
                  value={item.action}
                  onChange={(event) => choose(item.commit, event.target.value as RebaseAction)}
                >
                  {ACTIONS.map(([action, label]) => (
                    <option key={action} value={action}>
                      {label}
                    </option>
                  ))}
                </select>
                {item.action === 'reword' && (
                  <textarea
                    rows={2}
                    aria-label={`New message for ${name}`}
                    value={item.message ?? ''}
                    onChange={(event) => update(item.commit, { message: event.target.value })}
                  />
                )}
              </li>
            );
          })}
      </ol>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}
