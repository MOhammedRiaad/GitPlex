import { Component, type ReactNode, useState } from 'react';
import type { BlameTarget, CompareTarget, ConflictTarget, LinesTarget, SearchTarget, ViewState } from '../../src/shared/protocol';
import { Activity } from './components/Activity';
import { Blame } from './components/Blame';
import { Compare } from './components/Compare';
import { ConflictEditor } from './components/ConflictEditor';
import { Graph } from './components/Graph';
import { Icon } from './components/Icon';
import { Lines } from './components/Lines';
import { HealthProvider, ProjectHealth } from './components/ProjectHealth';
import { SearchFiles } from './components/SearchFiles';
import { Setup } from './components/Setup';
import { Sidebar } from './components/Sidebar';
import { useClient, useViewState } from './lib/host';
import { OperationsProvider } from './lib/operations';

export type ViewKind = 'sidebar' | 'graph' | 'setup' | 'lines' | 'blame' | 'conflict' | 'compare' | 'search' | 'activity';
export type Target = LinesTarget | BlameTarget | ConflictTarget | CompareTarget | SearchTarget;

class ErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  override state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : 'Something went wrong.' };
  }

  override render() {
    if (this.state.error) {
      return (
        <main className="empty">
          <Icon name="code:error" />
          <p>{this.state.error}</p>
          <button type="button" className="secondary" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

/** `target` says what the last five views are about. */
export function App(props: { view: ViewKind; target?: Target | null }) {
  const state = useViewState();
  return (
    <HealthProvider
      root={state.status === 'ready' ? state.repo.root : null}
      damaged={state.status === 'ready' ? state.repo.damaged === true : state.status === 'error'}
    >
      <View {...props} state={state} />
    </HealthProvider>
  );
}

function View({ view, target = null, state }: { view: ViewKind; target?: Target | null; state: ViewState }) {
  // The other tabs have no place to show afterwards what a repair did.
  if (state.status !== 'ready') return <NotReady state={state} canRepair={view === 'sidebar' || view === 'setup'} />;
  const { repo, mode, repositoryCount } = state;
  // The key starts over when another repository is chosen, so nothing carries across.
  return (
    <ErrorBoundary>
      <OperationsProvider key={repo.root} repo={repo} expert={mode === 'expert'}>
        {view === 'conflict' && target ? (
          <ConflictEditor repo={repo} target={target as ConflictTarget} />
        ) : view === 'compare' && target ? (
          <Compare repo={repo} target={target as CompareTarget} />
        ) : view === 'search' && target ? (
          <SearchFiles repo={repo} mode={mode} target={target as SearchTarget} />
        ) : view === 'lines' && target && 'side' in target ? (
          <Lines repo={repo} mode={mode} target={target} />
        ) : view === 'blame' && target ? (
          <Blame repo={repo} target={target as BlameTarget} />
        ) : view === 'graph' ? (
          <Graph repo={repo} mode={mode} />
        ) : view === 'activity' ? (
          <Activity repo={repo} />
        ) : view === 'setup' ? (
          <Setup repo={repo} mode={mode} />
        ) : (
          <Sidebar repo={repo} mode={mode} repositoryCount={repositoryCount} />
        )}
      </OperationsProvider>
    </ErrorBoundary>
  );
}

function NotReady({ state, canRepair }: { state: Exclude<ViewState, { status: 'ready' }>; canRepair: boolean }) {
  const client = useClient();
  const [problem, setProblem] = useState<string | null>(null);
  switch (state.status) {
    case 'loading':
      return <p role="status" className="empty">Looking for a repository…</p>;
    case 'error':
      return (
        <main className="empty">
          <Icon name="code:error" />
          <h1 className="empty-title">{state.message}</h1>
          {state.suggestion && !(state.canCheck && canRepair) && <p className="hint">{state.suggestion}</p>}
          {state.canCheck && canRepair && <ProjectHealth />}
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
          <button
            type="button"
            className="link"
            onClick={() => {
              setProblem(null);
              client.request('openBackup', {}).catch((error: Error) => setProblem(error.message));
            }}
          >
            Open a backup
          </button>
          {problem && <p role="alert">{problem}</p>}
        </main>
      );
  }
}
