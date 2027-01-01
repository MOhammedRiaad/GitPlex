import { useEffect, useRef, useState } from 'react';
import { COMMITS_ACTIONS, type CommitsFacts, type CommitsTools } from '../lib/commitsActions';
import { useOperations } from '../lib/operations';
import { Icon, IconButton } from './Icon';
import { useLongList } from './LongList';

/** Several selected commits, and what can be done with all of them. */
export function SelectionPanel({
  facts,
  tools,
  onRemove,
  onClose,
}: {
  facts: CommitsFacts;
  tools: CommitsTools;
  onRemove: (oid: string) => void;
  onClose: () => void;
}) {
  const { busy } = useOperations();
  const [shown, more] = useLongList(facts.commits);
  const list = useRef<HTMLUListElement>(null);
  /** Where the button that had the focus was, which is gone now. */
  const [removed, setRemoved] = useState<{ at: number } | null>(null);
  useEffect(() => {
    if (!removed) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>('.icon-button');
    buttons?.[Math.min(removed.at, buttons.length - 1)]?.focus();
  }, [removed]);

  return (
    <aside className="commit-panel" aria-label="Selected commits">
      <div className="title-row">
        <h2>{facts.commits.length} commits selected</h2>
        <IconButton icon="code:close" label="Close details" onClick={onClose} />
      </div>
      <div className="button-row">
        {COMMITS_ACTIONS.filter((action) => action.applies(facts)).map((action) => (
          <button key={action.id} type="button" className="secondary" disabled={busy && !action.whileBusy} onClick={() => action.run(facts, tools)}>
            <Icon name={action.icon} />
            {action.label(facts)}
          </button>
        ))}
      </div>
      {facts.reasons.map((reason) => (
        <p key={reason} className="hint">
          {reason}
        </p>
      ))}
      <ul className="file-list" ref={list} aria-label="Selected commits, newest first">
        {shown.map(({ oid, subject }, at) => (
          <li key={oid} className="row">
            <span className="row-main" title={subject}>
              <code>{oid.slice(0, 7)}</code>
              <span className="row-name">{subject || '(no message)'}</span>
            </span>
            <IconButton
              icon="code:remove"
              label={`Take “${subject || '(no message)'}” (${oid.slice(0, 7)}) out of the selection`}
              onClick={() => {
                setRemoved({ at });
                onRemove(oid);
              }}
            />
          </li>
        ))}
        {more}
      </ul>
    </aside>
  );
}
