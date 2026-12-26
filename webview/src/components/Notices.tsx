import { Icon, IconButton, type IconName } from './Icon';

export interface Notice {
  id: number;
  tone: 'success' | 'info' | 'warning' | 'error';
  message: string;
  suggestion?: string | undefined;
  /** What a check said, for reading. */
  output?: string | undefined;
  canUndo?: boolean;
  hasLog?: boolean;
  /** The version before and after, when commits got replaced. */
  rewrote?: { from: string; to: string } | undefined;
}

const ICONS: Record<Notice['tone'], IconName> = {
  success: 'code:pass-filled',
  info: 'code:info',
  warning: 'code:warning',
  error: 'code:error',
};

/** The outcome of the last action. Stays until the next one, so there’s time to read it and undo. */
export function Notices({
  notices,
  onDismiss,
  onUndo,
  onShowLog,
  onCompare,
}: {
  notices: Notice[];
  onDismiss: () => void;
  onUndo: () => void;
  onShowLog: () => void;
  onCompare: (versions: { from: string; to: string }) => void;
}) {
  return (
    <div className="notices" role="status">
      {notices.map((notice) => (
        <div key={notice.id} className={`notice notice-${notice.tone}`}>
          <Icon name={ICONS[notice.tone]} />
          <div className="notice-text">
            <p>{notice.message}</p>
            {notice.suggestion && <p className="hint">{notice.suggestion}</p>}
            {notice.output && (
              <pre className="notice-output" tabIndex={0} role="region" aria-label="What the check said">
                {notice.output}
              </pre>
            )}
            {(notice.canUndo || notice.hasLog || notice.rewrote) && (
              <p>
                {notice.canUndo && (
                  <button type="button" className="link" onClick={onUndo}>
                    Undo
                  </button>
                )}
                {notice.rewrote && (
                  <button type="button" className="link" onClick={() => onCompare(notice.rewrote!)}>
                    See what changed
                  </button>
                )}
                {notice.hasLog && (
                  <button type="button" className="link" onClick={onShowLog}>
                    Show log
                  </button>
                )}
              </p>
            )}
          </div>
          <IconButton icon="code:close" label="Dismiss" onClick={onDismiss} />
        </div>
      ))}
    </div>
  );
}
