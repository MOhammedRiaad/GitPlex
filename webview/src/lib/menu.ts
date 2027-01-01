import { useEffect, useRef } from 'react';
import type { MenuTarget, ViewMenuAction } from '../../../src/shared/menu';
import { useClient } from './host';

/** Runs what was chosen in the menu of a right click. The menu itself is VS Code’s own. */
export function useMenu(listener: (action: ViewMenuAction, target: MenuTarget) => void): void {
  const client = useClient();
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    /** What was clicked, so that a dialog can give the focus back to it. VS Code takes it for its menu. */
    let origin: HTMLElement | null = null;
    const remember = ({ target }: Event) => {
      if (!(target instanceof Element)) return;
      origin =
        target.closest<HTMLElement>('button, [tabindex]') ??
        target.closest('[data-vscode-context]')?.querySelector<HTMLElement>('button') ??
        null;
    };
    document.addEventListener('contextmenu', remember, true);
    const stop = client.onMenu((action, target) => {
      // A dialog that’s open is asking something already.
      if (document.querySelector('dialog[open]')) return;
      if (origin?.isConnected) origin.focus();
      latest.current(action, target);
    });
    return () => {
      document.removeEventListener('contextmenu', remember, true);
      stop();
    };
  }, [client]);
}
