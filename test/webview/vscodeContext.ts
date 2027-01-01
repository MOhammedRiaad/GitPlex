import type { Context } from '../helpers/menu';

/**
 * As VS Code does it (read from `webview/browser/pre/index.html` of 1.151.1): it merges the
 * `data-vscode-context` of what was clicked and of everything around it, and the nearest one wins.
 */
export function contextOf(target: Element): Context {
  let context: Context = {};
  let element: Element | null = target;
  while (element) {
    element = element.closest('[data-vscode-context]');
    if (!element) break;
    context = { ...(JSON.parse(element.getAttribute('data-vscode-context')!) as Context), ...context };
    element = element.parentElement;
  }
  return context;
}
