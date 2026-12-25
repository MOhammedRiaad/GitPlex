import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { OperationPlan, OperationRequest } from '../../../src/shared/types';
import { timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { Icon, type IconName } from './Icon';

interface Props {
  operation: OperationRequest;
  /** Null for actions with a form, which are planned as the user fills it in. */
  plan: OperationPlan | null;
  outdated: boolean;
  expert: boolean;
  busy: boolean;
  onConfirm(operation: OperationRequest, plan: OperationPlan): void;
  onCancel(): void;
}

type Planning =
  | { status: 'planning' }
  | { status: 'planned'; plan: OperationPlan }
  | { status: 'refused'; problem: string; suggestion?: string | undefined };

const TITLES: Partial<Record<OperationRequest['type'], string>> = {
  createBranch: 'Create a branch',
  renameBranch: 'Rename a branch',
  merge: 'Merge a branch',
  pull: 'Pull',
};

const ICONS: Record<OperationRequest['type'], IconName> = {
  stage: 'code:add',
  unstage: 'code:remove',
  discard: 'discard-changes',
  commit: 'commit',
  uncommit: 'undo',
  createBranch: 'branch',
  switchBranch: 'branch',
  trackBranch: 'branch',
  checkoutCommit: 'code:location',
  renameBranch: 'code:edit',
  deleteBranch: 'code:trash',
  merge: 'merge',
  revert: 'revert',
  fetch: 'fetch',
  pull: 'pull',
  push: 'push',
  continue: 'code:check',
  abort: 'code:circle-slash',
  undo: 'undo',
  redo: 'redo',
};

/** Shows what an action will do, lets the user adjust it, and asks for a yes. */
export function OperationDialog({ operation: initial, plan, outdated, expert, busy, onConfirm, onCancel }: Props) {
  const client = useClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [operation, setOperation] = useState(initial);
  const [planning, setPlanning] = useState<Planning>(plan ? { status: 'planned', plan } : { status: 'planning' });
  const [edited, setEdited] = useState(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // React focuses elements before the dialog opens, when they can't take focus yet.
    element.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
  }, []);

  // A new plan from outside means the repository changed while this was open.
  useEffect(() => {
    if (plan) setPlanning({ status: 'planned', plan });
  }, [plan]);

  useEffect(() => {
    if (operation === initial && plan) return;
    let current = true;
    const timer = setTimeout(
      () => {
        client.request('plan', { operation }).then(
          (result) => {
            if (!current) return;
            setPlanning(
              result.ok
                ? { status: 'planned', plan: result.plan }
                : { status: 'refused', problem: result.problem, suggestion: result.suggestion },
            );
          },
          (error: Error) => current && setPlanning({ status: 'refused', problem: error.message }),
        );
      },
      operation === initial ? 0 : 150,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The plan prop only matters when the dialog opens. Later ones arrive through the effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, operation, initial]);

  const change = (next: OperationRequest) => {
    setEdited(true);
    setOperation(next);
    setPlanning({ status: 'planning' });
  };

  const shown = planning.status === 'planned' ? planning.plan : null;
  const danger = shown?.risk === 'danger';
  const fields = renderFields(operation, expert, change);
  // Don't complain about an empty name before anything was typed.
  const showProblem = planning.status === 'refused' && (edited || !('name' in operation || 'to' in operation));

  return (
    <dialog
      ref={dialog}
      className={`operation-dialog risk-${shown?.risk ?? 'safe'}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (shown && !busy) onConfirm(operation, shown);
        }}
      >
        <h1 id={titleId}>
          <span className="title-icon">
            <Icon name={operation.type === 'push' && danger ? 'force-push' : ICONS[operation.type]} />
          </span>
          {shown?.title ?? TITLES[operation.type] ?? 'Review'}
        </h1>
        <div className="dialog-body">
          {outdated && (
            <Message tone="warning">The repository changed, so nothing ran. Check the updated plan.</Message>
          )}
          {fields}
          <div aria-live="polite">
            {showProblem && planning.status === 'refused' && (
              <Message tone="error">
                {planning.problem} {planning.suggestion}
              </Message>
            )}
            {shown && <Plan plan={shown} />}
          </div>
        </div>
        <div className="dialog-actions">
          {/* In a risky dialog, pressing Enter by reflex should do nothing harmful. */}
          <button type="button" className="secondary" onClick={onCancel} disabled={busy} data-initial-focus={(danger && !fields) || undefined}>
            Cancel
          </button>
          <button
            type="submit"
            className={danger ? 'danger' : 'primary'}
            disabled={!shown || busy}
            data-initial-focus={(!danger && !fields) || undefined}
          >
            {busy ? 'Working…' : (shown?.confirmLabel ?? 'Continue')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function Message({ tone, children }: { tone: 'warning' | 'error'; children: ReactNode }) {
  return (
    <p className={`message message-${tone}`}>
      <Icon name={`code:${tone}`} />
      <span>{children}</span>
    </p>
  );
}

function Plan({ plan }: { plan: OperationPlan }) {
  return (
    <>
      <p>{plan.summary}</p>
      {plan.warnings.map((warning) => (
        <Message key={warning} tone="warning">
          {warning}
        </Message>
      ))}
      {plan.files && (
        <section>
          <h2>{plan.files.heading}</h2>
          <ul className="plan-list">
            {plan.files.paths.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </section>
      )}
      {plan.commits && plan.commits.total > 0 && (
        <section>
          <h2>{plan.commits.heading}</h2>
          <ul className="plan-list">
            {plan.commits.items.map((commit) => (
              <li key={commit.oid} className="plan-commit">
                <Icon name="commit" />
                <span>
                  {commit.subject || '(no message)'}{' '}
                  <span className="hint">
                    {commit.author}, {timeAgo(commit.date)}
                  </span>
                </span>
              </li>
            ))}
            {plan.commits.total > plan.commits.items.length && (
              <li className="hint">and {plan.commits.total - plan.commits.items.length} more</li>
            )}
          </ul>
        </section>
      )}
      {plan.steps.length > 0 && (
        <section>
          <h2>{plan.steps.length === 1 ? 'Git command' : 'Git commands'}</h2>
          <ol className="plan-steps">
            {plan.steps.map((step) => (
              <li key={step.command}>
                <code>{step.command}</code>
                <p className="hint">{step.explanation}</p>
              </li>
            ))}
          </ol>
        </section>
      )}
      <p className={plan.undo.available ? 'undo-note available' : 'undo-note'}>
        <Icon name={plan.undo.available ? 'undo' : 'code:circle-slash'} />
        <span>{plan.undo.note}</span>
      </p>
    </>
  );
}

function renderFields(
  operation: OperationRequest,
  expert: boolean,
  change: (operation: OperationRequest) => void,
): ReactNode {
  switch (operation.type) {
    case 'createBranch':
      return (
        <>
          <TextField label="Branch name" value={operation.name} onChange={(name) => change({ ...operation, name })} />
          {operation.startPoint && (
            <p className="hint">
              Starts from {/^[0-9a-f]{40,}$/.test(operation.startPoint) ? operation.startPoint.slice(0, 7) : operation.startPoint}
            </p>
          )}
          <Checkbox
            label="Switch to the new branch"
            checked={operation.checkout}
            onChange={(checkout) => change({ ...operation, checkout })}
          />
        </>
      );
    case 'renameBranch':
      return (
        <TextField
          label={`New name for ${operation.from}`}
          value={operation.to}
          onChange={(to) => change({ ...operation, to })}
        />
      );
    case 'merge':
      return (
        <Choice
          label="How to combine"
          value={operation.strategy}
          onChange={(strategy) => change({ ...operation, strategy })}
          options={[
            ['auto', 'Let Git decide'],
            ['no-ff', 'Always create a merge commit'],
            ['squash', 'Combine everything into one change (squash)'],
            ...(expert ? ([['ff-only', 'Fast-forward only']] as const) : []),
          ]}
        />
      );
    case 'pull':
      return (
        <Choice
          label="How to combine"
          value={operation.strategy}
          onChange={(strategy) => change({ ...operation, strategy })}
          options={[
            ['merge', 'Merge the new commits into mine'],
            ['rebase', 'Put my commits on top (rebase)'],
            ['ff-only', 'Only if I have no commits of my own (fast-forward)'],
          ]}
        />
      );
    default:
      return null;
  }
}

function TextField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-initial-focus
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}

function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value as T)} data-initial-focus>
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}
