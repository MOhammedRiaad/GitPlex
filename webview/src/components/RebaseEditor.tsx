import { type CSSProperties, useEffect, useRef, useState } from 'react';
import type { CommitSummary, OperationRequest, RebaseAction, RebaseItem } from '../../../src/shared/types';
import { EDIT_STEP, keepAll } from '../lib/editCommits';
import { plural } from '../lib/format';
import { useClient } from '../lib/host';
import type { FormLists } from '../lib/operations';
import { makeRoom, useDragOrder } from '../lib/useDragOrder';
import { Icon, IconButton } from './Icon';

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
  end,
  onChange,
}: {
  operation: Rebase;
  /** Newest first. With more than the request has, the older ones can be added. */
  commits: readonly CommitSummary[];
  end?: FormLists['end'];
  /** With `silent`, this doesn’t count as a change by the user. */
  onChange: (operation: Rebase, silent?: boolean) => void;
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
  /** Both positions are those in the request. */
  const moveTo = (index: number, target: number) => {
    const { current } = latest;
    const next = [...current.items];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    setAnnouncement(`${subject(item!.commit)} is now ${next.length - target} of ${next.length}.`);
    onChange({ ...current, items: next });
  };
  const move = (index: number, by: 1 | -1) => {
    setMoved({ commit: items[index]!.commit, button: by === 1 ? 'up' : 'down' });
    moveTo(index, index + by);
  };
  // The list has the newest on top, so it counts the other way.
  const { drag, handle, onScroll } = useDragOrder(list, items.map((item) => `${item.action} ${item.commit}`).join(), (from, to) =>
    moveTo(items.length - 1 - from, items.length - 1 - to),
  );

  // Those in the request are always the newest ones, in any order.
  const older = commits.slice(items.length, items.length + EDIT_STEP);
  const allShown = commits.length <= items.length;
  /** The row to focus, because the button that had the focus is gone. */
  const [reveal, setReveal] = useState<string | null>(null);
  useEffect(() => {
    if (reveal) list.current?.querySelector<HTMLSelectElement>(`[data-commit="${reveal}"] select`)?.focus();
  }, [reveal]);
  const showOlder = () => {
    const { current } = latest;
    const added = keepAll(older);
    if (items.length + older.length === commits.length) setReveal(older[0]!.oid);
    setAnnouncement(`${plural(older.length, 'older commit')} added at the bottom. ${items.length + older.length} are shown.`);
    onChange({ ...current, base: added.base, items: [...added.items, ...current.items] }, true);
  };

  return (
    <div className="field">
      <p className="hint">
        {items.length > 1
          ? 'Newest on top. Drag commits to move them, or use the arrows. You can also change, combine, rename or remove them.'
          : 'You can change this commit’s message, or stop to change its files.'}
      </p>
      <ol className={`rebase-list${drag ? ' dragging' : ''}`} ref={list} aria-label="Commits, newest first" onScroll={onScroll}>
        {items
          .map((item, index) => ({ item, index }))
          .reverse()
          .map(({ item, index }, row) => {
            const name = subject(item.commit);
            const dragged = drag?.from === row;
            const shift = drag ? (dragged ? drag.offset : makeRoom(drag, row)) : 0;
            return (
              <li
                key={item.commit}
                data-commit={item.commit}
                className={`rebase-row action-${item.action}${dragged ? ' dragged' : ''}`}
                style={shift ? ({ '--drag': `${shift}px` } as CSSProperties) : undefined}
              >
                <span className="rebase-move">
                  {items.length > 1 && (
                    // Only for the pointer. The buttons do the same for everyone else.
                    <span className="rebase-handle" aria-hidden="true" title="Drag to move" {...handle(row)}>
                      <Icon name="code:gripper" />
                    </span>
                  )}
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
                    rows={Math.max(2, Math.min(8, (item.message ?? '').split('\n').length))}
                    // Where the dialog starts when it was opened to change this message.
                    data-initial-focus
                    aria-label={`New message for ${name}`}
                    value={item.message ?? ''}
                    onChange={(event) => update(item.commit, { message: event.target.value })}
                  />
                )}
              </li>
            );
          })}
      </ol>
      {older.length > 0 && (
        <button type="button" className="secondary rebase-older" onClick={showOlder}>
          Show {plural(older.length, 'older commit')}
        </button>
      )}
      {allShown && end?.stop && (
        <p className="hint">
          {end.stop === 'merge'
            ? `The commit before these is a merge, “${end.merge || '(no message)'}”. It and everything older can’t be edited here.`
            : end.stop === 'limit'
              ? `These are the latest ${commits.length}. Older ones can’t be edited here.`
              : 'This copy of the project doesn’t have older commits.'}
        </p>
      )}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}
