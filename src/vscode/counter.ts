import * as vscode from 'vscode';
import type { ChangeCount } from '../shared/changeCount';

/**
 * The number on the GitPlex icon. VS Code can’t put one on the sidebar before it was first opened, so a view
 * that never shows carries it. VS Code adds up the numbers of all views, so no other view may have one.
 */
export function createCounter() {
  const view = vscode.window.createTreeView<never>('gitplex.count', {
    treeDataProvider: { getChildren: () => [], getTreeItem: (item) => item },
  });
  return {
    show: (count: ChangeCount | null) => void (view.badge = count ?? undefined),
    shown: () => view.badge,
    dispose: () => view.dispose(),
  };
}
