/**
 * The entries of the menus that a right click opens, in their order and groups. `package.json` contributes
 * the same ones, and the views have what each of them does in their tables.
 */
export const MENU = {
  commit: [
    ['newBranch'],
    ['cherryPick', 'revert', 'uncommit'],
    ['changeMessage', 'edit', 'split', 'combine', 'moveCommits'],
    ['goBack', 'moveBranch', 'goToCommit'],
    ['tag', 'compare', 'search'],
    ['copyId', 'copyMessage', 'openWebsite', 'copyLink'],
  ],
  branch: [['switch', 'track'], ['newBranch', 'merge', 'update'], ['compare'], ['rename', 'delete', 'deleteRemote'], ['worktree'], ['copyName', 'openWebsite', 'copyLink']],
  tag: [['newBranch', 'delete', 'copyName']],
  /** Several selected commits. */
  commits: [
    ['combine', 'revert', 'copy'],
    ['compare', 'copyIds'],
  ],
} as const;

export type MenuSection = keyof typeof MENU;
export type MenuAction = { [S in MenuSection]: `${S}.${(typeof MENU)[S][number][number]}` }[MenuSection];

/** Copying is done by the host, without asking the view. */
export const COPIED = ['commit.copyId', 'commit.copyMessage', 'branch.copyName', 'tag.copyName', 'commits.copyIds'] as const satisfies readonly MenuAction[];
export type CopyAction = (typeof COPIED)[number];
export type ViewMenuAction = Exclude<MenuAction, CopyAction>;

export const isCopy = (action: MenuAction): action is CopyAction => (COPIED as readonly MenuAction[]).includes(action);

export const MENU_ACTIONS: readonly MenuAction[] = (Object.keys(MENU) as MenuSection[]).flatMap((section) =>
  MENU[section].flat().map((name) => `${section}.${name}` as MenuAction),
);

/** What was right-clicked. */
export interface MenuTarget {
  commit?: string;
  /** A branch or tag by its full name. */
  ref?: string;
  /** Several selected commits, newest first. */
  commits?: string[];
}
