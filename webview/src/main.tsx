import '@vscode/codicons/dist/codicon.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App, type ViewKind } from './App';
import { HostClient, type HostApi } from './lib/client';
import { ClientProvider } from './lib/host';

declare function acquireVsCodeApi(): HostApi;

const client = new HostClient(acquireVsCodeApi(), window);
const view = (document.body.dataset['view'] ?? 'sidebar') as ViewKind;

createRoot(document.getElementById('root')!).render(
  <ClientProvider client={client}>
    <App view={view} />
  </ClientProvider>,
);
