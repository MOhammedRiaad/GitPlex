import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import type { ViewState } from '../../../src/shared/protocol';
import type { HostClient } from './client';

const ClientContext = createContext<HostClient | null>(null);

export function ClientProvider({ client, children }: { client: HostClient; children: ReactNode }) {
  return <ClientContext value={client}>{children}</ClientContext>;
}

export function useClient(): HostClient {
  const client = useContext(ClientContext);
  if (!client) throw new Error('ClientProvider is missing.');
  return client;
}

/** The latest state from the host. */
export function useViewState(): ViewState {
  const client = useClient();
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  useEffect(() => {
    let active = true;
    let updated = false;
    const stop = client.onState((next) => {
      updated = true;
      setState(next);
    });
    void client.request('getState', {}).then(
      (first) => {
        // An update may overtake the first answer, and then it’s newer.
        if (active && !updated) setState(first);
      },
      (reason: unknown) => {
        if (active && !updated) {
          setState({ status: 'error', message: reason instanceof Error ? reason.message : 'Could not load repository state.' });
        }
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, [client]);
  return state;
}
