import { useEffect, useRef } from 'react';
import type { MenuTarget, ViewMenuAction } from '../../../src/shared/menu';
import { useClient } from './host';

/** Runs what was chosen in the menu of a right click. The menu itself is VS Code’s own. */
export function useMenu(listener: (action: ViewMenuAction, target: MenuTarget) => void): void {
  const client = useClient();
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    /** What was clicked, so that it can have the focus back. VS Code takes it for its menu. */
    let origin: HTMLElement | null = null;
    let opened = false;
    const remember = ({ target }: Event) => {
      if (!(target instanceof Element)) return;
      opened = true;
      origin =
        target.closest<HTMLElement>('button, [tabindex]') ??
        target.closest('[data-vscode-context]')?.querySelector<HTMLElement>('button') ??
        null;
    };
    /** VS Code gives the focus back to the page only, where the keys do nothing. */
    const restore = () => {
      if (opened && origin?.isConnected && document.activeElement === document.body) origin.focus({ preventScroll: true });
      opened = false;
    };
    document.addEventListener('contextmenu', remember, true);
    window.addEventListener('focus', restore);
    const stop = client.onMenu((action, target) => {
      // A dialog that’s open is asking something already.
      if (document.querySelector('dialog[open]')) return;
      if (origin?.isConnected) origin.focus();
      latest.current(action, target);
    });
    return () => {
      document.removeEventListener('contextmenu', remember, true);
      window.removeEventListener('focus', restore);
      stop();
    };
  }, [client]);
}
