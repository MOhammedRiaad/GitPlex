import type { BlameTarget, LinesTarget, ViewState } from '../../src/shared/protocol';
import { Blame } from './components/Blame';
import { Graph } from './components/Graph';
import { Icon } from './components/Icon';
import { Lines } from './components/Lines';
import { Setup } from './components/Setup';
import { Sidebar } from './components/Sidebar';
import { useClient, useViewState } from './lib/host';
import { OperationsProvider } from './lib/operations';

export type ViewKind = 'sidebar' | 'graph' | 'lines' | 'setup' | 'blame';

/** `target` says which file the `lines` and `blame` views are about. */
export function App({ view, target = null }: { view: ViewKind; target?: LinesTarget | BlameTarget | null }) {
  const state = useViewState();
  if (state.status !== 'ready') return <NotReady state={state} />;
  const { repo, mode, repositoryCount } = state;
  // The key starts over when another repository is chosen, so nothing carries across.
  return (
    <OperationsProvider key={repo.root} expert={mode === 'expert'}>
      {view === 'lines' && target && 'side' in target ? (
        <Lines repo={repo} mode={mode} target={target} />
      ) : view === 'blame' && target ? (
        <Blame repo={repo} target={target} />
      ) : view === 'graph' ? (
        <Graph repo={repo} mode={mode} />
      ) : view === 'setup' ? (
        <Setup repo={repo} mode={mode} />
      ) : (
        <Sidebar repo={repo} mode={mode} repositoryCount={repositoryCount} />
      )}
    </OperationsProvider>
  );
}

function NotReady({ state }: { state: Exclude<ViewState, { status: 'ready' }> }) {
  const client = useClient();
  switch (state.status) {
    case 'loading':
      return <p className="empty">Looking for a repository…</p>;
    case 'error':
      return (
        <main className="empty">
          <Icon name="code:error" />
          <p>{state.message}</p>
          {state.suggestion && <p className="hint">{state.suggestion}</p>}
          <button type="button" className="link" onClick={() => void client.request('showLog', {})}>
            Show log
          </button>
        </main>
      );
    case 'none':
      return (
        <main className="empty">
          <Icon name="branch" />
          <p>
            {state.hasFolder
              ? 'This folder isn’t tracked by Git yet. Start tracking it to save versions of your work.'
              : 'Open a folder to get started, or download a repository from the web.'}
          </p>
          {state.hasFolder && (
            <button type="button" className="primary wide" onClick={() => void client.request('initRepository', {})}>
              Start tracking this folder
            </button>
          )}
          <button type="button" className="secondary wide" onClick={() => void client.request('cloneRepository', {})}>
            Clone a repository
          </button>
        </main>
      );
  }
}
