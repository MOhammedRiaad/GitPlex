import '@vscode/codicons/dist/codicon.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App, type Target, type ViewKind } from './App';
import { HostClient, type HostApi } from './lib/client';
import { ClientProvider } from './lib/host';

declare function acquireVsCodeApi(): HostApi;

const client = new HostClient(acquireVsCodeApi(), window);
const { view = 'sidebar', target } = document.body.dataset;

createRoot(document.getElementById('root')!).render(
  <ClientProvider client={client}>
    <App view={view as ViewKind} target={target ? (JSON.parse(target) as Target) : null} />
  </ClientProvider>,
);
