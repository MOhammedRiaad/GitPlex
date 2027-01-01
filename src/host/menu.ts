import { z } from 'zod';
import type { MenuAction, MenuSection, MenuTarget } from '../shared/menu';
import { commitIds, fullRef, oid } from './validate';

/**
 * A command of a menu gets what VS Code read from the page, and anyone can run it with anything else. Only
 * what’s used is checked and passed on.
 */

const graph = z.literal('gitplex.graph');
/** Which repository the view showed. Always needed, so that nothing happens in another one. */
const common = { gitplexRoot: z.string().max(10_000) };

const ARGUMENTS = {
  commit: z.object({ ...common, webview: graph, webviewSection: z.literal('commit'), gitplexCommit: oid }),
  branch: z.object({
    ...common,
    webview: z.enum(['gitplex.graph', 'gitplex.sidebar']),
    webviewSection: z.literal('branch'),
    gitplexRef: fullRef.refine((value) => !value.startsWith('refs/tags/')),
  }),
  tag: z.object({ ...common, webview: graph, webviewSection: z.literal('tag'), gitplexRef: fullRef.refine((value) => value.startsWith('refs/tags/')) }),
  commits: z.object({ ...common, webview: graph, webviewSection: z.literal('commits'), gitplexCommits: commitIds }),
};

export const MENU_HINTS: Record<MenuSection, string> = {
  commit: 'Right-click a commit in the graph for this.',
  branch: 'Right-click a branch for this.',
  tag: 'Right-click a tag in the graph for this.',
  commits: 'Select several commits in the graph and right-click one of them for this.',
};

export const sectionOf = (action: MenuAction) => action.slice(0, action.indexOf('.')) as MenuSection;

export interface MenuClick {
  view: 'gitplex.graph' | 'gitplex.sidebar';
  root: string | undefined;
  target: MenuTarget;
}

export function parseMenuArgument(action: MenuAction, argument: unknown): MenuClick | null {
  const parsed = ARGUMENTS[sectionOf(action)].safeParse(argument);
  if (!parsed.success) return null;
  const { data } = parsed;
  return {
    view: data.webview,
    root: data.gitplexRoot,
    target:
      'gitplexCommit' in data ? { commit: data.gitplexCommit } : 'gitplexCommits' in data ? { commits: data.gitplexCommits } : { ref: data.gitplexRef },
  };
}
