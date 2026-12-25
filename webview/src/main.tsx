import '@vscode/codicons/dist/codicon.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App, type Target, type ViewKind } from './App';
import { HostClient, type HostApi } from './lib/client';
import { ClientProvider } from './lib/host';

declare function acquireVsCodeApi(): HostApi;

function parseTarget(raw: string | undefined): Target | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Target) : null;
  } catch {
    return null;
  }
}

const client = new HostClient(acquireVsCodeApi(), window);
const { view = 'sidebar', target } = document.body.dataset;

createRoot(document.getElementById('root')!).render(
  <ClientProvider client={client}>
    <App view={view as ViewKind} target={parseTarget(target)} />
  </ClientProvider>,
);
