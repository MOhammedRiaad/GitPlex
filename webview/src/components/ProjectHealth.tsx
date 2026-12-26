import { createContext, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
import type { Health } from '../../../src/shared/types';
import { plural } from '../lib/format';
import { useClient } from '../lib/host';
import { Icon } from './Icon';

const LastHealth = createContext<[Health | null, (health: Health | null) => void]>([null, () => undefined]);

/** What the last check or repair found. */
export const useHealth = () => useContext(LastHealth);

/** Keeps that around, because a repair can make the project readable again, and then a whole other view appears. */
export function HealthProvider({ root, damaged, children }: { root: string | null; damaged: boolean; children: ReactNode }) {
  const [health, setHealth] = useState<Health | null>(null);
  const known = useRef(root);
  useEffect(() => {
    if (root === null) return;
    if (known.current !== null && known.current !== root) setHealth(null);
    known.current = root;
  }, [root]);
  // An older report would say that everything’s in order.
  useEffect(() => {
    if (damaged) setHealth(null);
  }, [damaged]);
  return <LastHealth.Provider value={[health, setHealth]}>{children}</LastHealth.Provider>;
}

/** Looks for damage in the data that Git keeps, and repairs it. Works when nothing else does, so it doesn’t need a readable project. */
export function ProjectHealth({ busy = false }: { busy?: boolean }) {
  const client = useClient();
  const [health, setHealth] = useHealth();
  const [running, setRunning] = useState<'check' | 'repair' | null>(null);
  const [download, setDownload] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const run = async (kind: 'check' | 'repair', request: () => Promise<Health | null>) => {
    setRunning(kind);
    setError(null);
    try {
      const result = await request();
      if (result) setHealth(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Something went wrong.');
    } finally {
      setRunning(null);
    }
  };
  const remotes = health?.remotes ?? [];
  return (
    <div className="health">
      <div className="button-row">
        <button type="button" className="secondary" disabled={busy || running !== null} onClick={() => void run('check', () => client.request('checkProject', {}))}>
          <Icon name="code:pulse" />
          Check for damage
        </button>
      </div>
      <div role="status">
        {running && <p className="hint">{running === 'check' ? 'Checking. For a large project, this can take minutes.' : 'Repairing. This can take minutes.'}</p>}
        {!running && health && <Result health={health} />}
      </div>
      {error && <p role="alert">{error}</p>}
      {!running && health && health.problems.length > 0 && (
        <section className="health-repair" aria-label="Repair">
          <p>
            <strong>{health.fixed.length > 0 ? 'Try the repair again' : 'What a repair does'}</strong>
          </p>
          <ul className="advice">
            <li>Moves damaged files to a folder inside .git, so that nothing gets deleted.</li>
            <li>Takes missing parts from your own files, where those are still the same.</li>
            {remotes.length > 0 && <li>Gets the rest from {remotes.join(' and ')}, if you want.</li>}
            <li>Points damaged branches to the newest version that’s still complete.</li>
          </ul>
          {remotes.length > 0 ? (
            <label className="checkbox">
              <input type="checkbox" checked={download} onChange={(event) => setDownload(event.target.checked)} />
              Download the whole history from {remotes.join(' and ')} again
            </label>
          ) : (
            <p className="hint">This project has no remote to get missing parts from.</p>
          )}
          <div className="button-row">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void run('repair', () => client.request('repairProject', { download: download && remotes.length > 0 }))}
            >
              <Icon name="code:tools" />
              Repair
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function Result({ health: { problems, more, complete, harmless, fixed, kept, trouble, details } }: { health: Health }) {
  const fine = problems.length === 0;
  return (
    <>
      {fixed.length > 0 && (
        <>
          <p>What the repair did:</p>
          <ul className="advice">
            {fixed.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {kept && (
            <p className="hint">
              The damaged files are in {kept}. You can delete that folder when everything works.
            </p>
          )}
        </>
      )}
      {trouble && (
        <p className="setup-problem">
          <Icon name="code:warning" />
          <span>{trouble}</span>
        </p>
      )}
      {fine ? (
        <p className="connection-good">
          <Icon name="code:pass" />
          <span>{fixed.length > 0 ? 'Everything is in order again.' : 'Everything is in order.'}</span>
        </p>
      ) : (
        <>
          <p className="setup-problem">
            <Icon name="code:error" />
            <span>{fixed.length > 0 ? 'These are still damaged or missing:' : 'These are damaged or missing:'}</span>
          </p>
          <ul className="advice">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
            {more > 0 && <li>and {more} more</li>}
          </ul>
          {!complete && <p className="hint">Git couldn’t check everything because of that, so there may be more.</p>}
          {fixed.length > 0 && (
            <p className="hint">Somebody else’s copy of the project or a backup may still have them. Your current files aren’t affected.</p>
          )}
        </>
      )}
      {harmless > 0 && <p className="hint">Git also found {plural(harmless, 'oddity', 'oddities')} that don’t hurt, such as notes about commits that were cleaned up.</p>}
      {!fine && details && <Details text={details} />}
    </>
  );
}

function Details({ text }: { text: string }) {
  const id = useId();
  return (
    <details>
      <summary id={id}>What Git said</summary>
      <p className="hint">
        <code>git fsck --full --name-objects</code>
      </p>
      <pre tabIndex={0} role="region" aria-labelledby={id}>
        {text}
      </pre>
    </details>
  );
}
