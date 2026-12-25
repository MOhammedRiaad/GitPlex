import type { HeadState } from '../../../src/shared/types';
import { Icon } from './Icon';

/** Your computer on one side, the remote on the other, and the commits that wait in between. */
export function SyncTrack({ head, hasRemote }: { head: HeadState; hasRemote: boolean }) {
  const linked = hasRemote && head.upstream !== null && !head.upstreamGone;
  const { ahead, behind } = head;
  const name = head.branch ?? (head.oid ? `Commit ${head.oid.slice(0, 7)}` : 'No branch');
  return (
    <div className="sync-track">
      <p className="sync-end" title={name}>
        <Icon name={head.branch ? 'computer' : 'commit'} />
        <span className="visually-hidden">{head.branch ? 'Current branch: ' : 'Not on a branch: '}</span>
        <strong>{name}</strong>
      </p>
      {/* The sentence below says the same in words. */}
      {hasRemote && (
        <>
          <span className={linked ? 'sync-line' : 'sync-line unlinked'} aria-hidden="true">
            {linked && ahead > 0 && (
              <span className="sync-count outgoing">
                {ahead}
                <span className="codicon codicon-arrow-right" />
              </span>
            )}
            {linked && behind > 0 && (
              <span className="sync-count incoming">
                <span className="codicon codicon-arrow-left" />
                {behind}
              </span>
            )}
            {linked && ahead === 0 && behind === 0 && <span className="codicon codicon-check" />}
          </span>
          <span className={linked ? 'sync-end' : 'sync-end unlinked'} aria-hidden="true" title={head.upstream ?? undefined}>
            <Icon name="remote" />
          </span>
        </>
      )}
    </div>
  );
}
