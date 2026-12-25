import type { ViewState } from '../../src/shared/protocol';
import { Graph } from './components/Graph';
import { Icon } from './components/Icon';
import { Sidebar } from './components/Sidebar';
import { useClient, useViewState } from './lib/host';
import { OperationsProvider } from './lib/operations';

export type ViewKind = 'sidebar' | 'graph';

export function App({ view }: { view: ViewKind }) {
  const state = useViewState();
  if (state.status !== 'ready') return <NotReady state={state} />;
  const { repo, mode, repositoryCount } = state;
  // The key starts over when another repository is chosen, so nothing carries across.
  return (
    <OperationsProvider key={repo.root} expert={mode === 'expert'}>
      {view === 'graph' ? (
        <Graph repo={repo} mode={mode} />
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
