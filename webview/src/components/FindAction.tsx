import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import type { Mode, RepoState } from '../../../src/shared/types';
import { type Action, GROUP_TITLES, searchActions, suggestedActions } from '../lib/actions';
import { plural } from '../lib/format';
import { Icon } from './Icon';

/** “What do you want to do?”: a search over everything the extension can do. */
export function FindAction({
  repo,
  mode,
  onChoose,
  onClose,
}: {
  repo: RepoState;
  mode: Mode;
  onChoose: (action: Action) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const typed = query.trim() !== '';
  const sections = typed ? [{ group: null, actions: searchActions(query, undefined, repo) }] : suggestedActions(mode);
  const list = sections.flatMap((section) => section.actions);
  const current = list[Math.min(active, list.length - 1)];
  const optionId = (action: Action) => `${id}-${action.id}`;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current!.focus();
    return () => {
      if (element.open && typeof element.close === 'function') element.close();
    };
  }, []);

  useEffect(() => {
    if (current) document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' });
  });

  /** A modal dialog keeps the focus inside, so it closes before anything else gets it. */
  const shut = () => {
    if (typeof dialog.current!.close === 'function') dialog.current!.close();
  };
  const leave = () => {
    shut();
    onClose();
  };
  const choose = (action: Action) => {
    if (action.unavailable?.(repo)) return;
    shut();
    onChoose(action);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const last = list.length - 1;
    if (event.key === 'ArrowDown') setActive(Math.min(last, Math.max(0, Math.min(active, last) + 1)));
    else if (event.key === 'ArrowUp') setActive(Math.max(0, Math.min(active, last) - 1));
    else if (event.key === 'Enter') {
      if (current) choose(current);
    } else if (event.key === 'Escape') leave();
    else return;
    event.preventDefault();
  };

  const option = (action: Action) => {
    const reason = action.unavailable?.(repo) ?? null;
    return (
      <div
        key={action.id}
        id={optionId(action)}
        role="option"
        aria-selected={action === current}
        aria-disabled={reason !== null}
        className="action-option"
        // Keeps the focus in the search field.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => choose(action)}
      >
        <Icon name={action.icon} />
        <span className="action-text">
          <span className="action-title">{action.title}</span>{' '}
          {action.expert && mode === 'beginner' && <span className="action-badge">Advanced action</span>}{' '}
          <span className="hint">{action.sentence}</span>
          {reason && <span className="action-reason"> Not now: {reason}</span>}
        </span>
      </div>
    );
  };

  return (
    <dialog
      ref={dialog}
      className="operation-dialog find-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        leave();
      }}
    >
      <h1 id={`${id}-title`}>What do you want to do?</h1>
      <div className="find-body">
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Search for an action"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={current ? optionId(current) : undefined}
          placeholder="Words such as undo, wrong branch or rebase"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <p className="hint" role="status">
          {list.length === 0 ? `No action matches “${query.trim()}”. Try other words.` : plural(list.length, 'action')}
        </p>
        <div id={`${id}-list`} className="action-list" role="listbox" aria-label="Actions">
          {sections.map(({ group, actions }) =>
            group ? (
              <div key={group} role="group" aria-label={GROUP_TITLES[group]}>
                <div className="action-group" aria-hidden="true">
                  {GROUP_TITLES[group]}
                </div>
                {actions.map(option)}
              </div>
            ) : (
              actions.map(option)
            ),
          )}
        </div>
      </div>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={leave}>
          Close
        </button>
      </div>
    </dialog>
  );
}
