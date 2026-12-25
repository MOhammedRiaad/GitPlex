import type { ReactNode } from 'react';

/**
 * Icons for Git ideas, drawn as tiny commit graphs with the newest commit on top, like the real
 * graph. The part marked `accent` is what the action creates or moves.
 */

const dot = (x: number, y: number, accent = false) => (
  <circle cx={x} cy={y} r={2} className={accent ? 'accent' : undefined} />
);

export const GIT_ICONS = {
  commit: (
    <>
      <path d="M8 1v4M8 11v4" />
      <circle cx={8} cy={8} r={3} className="accent" />
    </>
  ),
  // One commit that two lines grow from.
  branch: (
    <>
      <path d="M8 11C8 8 4 8 4 5M8 11c0-3 4-3 4-6" />
      {dot(8, 13)}
      {dot(4, 3)}
      {dot(12, 3, true)}
    </>
  ),
  // Two lines that end in one commit.
  merge: (
    <>
      <path d="M4 11c0-3 4-3 4-6M12 11c0-3-4-3-4-6" />
      {dot(4, 13)}
      {dot(12, 13)}
      {dot(8, 3, true)}
    </>
  ),
  // The extension's own mark, the same as media/icon.png and media/activity.svg.
  graph: (
    <>
      <path d="M4 5v6M4 11c0-3.5 8-1.8 8-5" />
      {dot(4, 3)}
      {dot(4, 13)}
      {dot(12, 4, true)}
    </>
  ),
  // Dashed, because fetching looks at new commits without adding them to your branch.
  fetch: (
    <>
      <path d="M8 1.5v7" strokeDasharray="1.8 1.8" />
      <path d="M5 6l3 3 3-3" />
      <circle cx={8} cy={13} r={2} strokeDasharray="1.6 1.5" />
    </>
  ),
  pull: (
    <>
      <path d="M8 1.5v7.3M5 6l3 3 3-3" />
      {dot(8, 13, true)}
    </>
  ),
  push: (
    <>
      <path d="M8 11V1.8M5 4.6l3-3 3 3" />
      {dot(8, 13, true)}
    </>
  ),
  'force-push': (
    <>
      <path d="M8 11V1.8M5 4.6l3-3 3 3M5 8.2l3-3 3 3" />
      {dot(8, 13, true)}
    </>
  ),
  revert: (
    <>
      <path d="M9.5 8H2M5 5L2 8l3 3" />
      <circle cx={12} cy={8} r={2.5} className="accent" />
    </>
  ),
  // A solid commit and its copy on another line.
  'copy-commit': (
    <>
      <path d="M4 5v8.5M6.5 3h3.2M8.2 1.2L10 3 8.2 4.8" />
      {dot(4, 3)}
      <circle cx={12.5} cy={3} r={2} className="accent" />
      <path d="M12.5 5v8.5" />
    </>
  ),
  // Something new that goes into an older commit.
  'add-to-commit': (
    <>
      <path d="M5 5v6" />
      {dot(5, 3)}
      {dot(5, 13, true)}
      <path d="M12 13H8.6M10.2 11.2L8.4 13l1.8 1.8M12 2v5M9.5 4.5h5" />
    </>
  ),
  // A cut between two commits in a row.
  'split-commit': (
    <>
      <path d="M8 5.5v1M8 9.5v1M1.5 8H4M6.75 8h2.5M12 8h2.5" />
      {dot(8, 3.5, true)}
      {dot(8, 12.5, true)}
    </>
  ),
  // Several commits that become one.
  'combine-commits': (
    <>
      <path d="M6.2 3.6L9.6 6.4M6.4 8h2.8M6.2 12.4l3.4-2.8" />
      {dot(4, 2.8)}
      {dot(4, 8)}
      {dot(4, 13.2)}
      <circle cx={12.2} cy={8} r={2.6} className="accent" />
    </>
  ),
  'edit-commits': (
    <>
      <path d="M4 5v1.2M4 9.8V11" />
      {dot(4, 3)}
      {dot(4, 8, true)}
      {dot(4, 13)}
      <path d="M11.5 3v10M9.5 5l2-2 2 2M9.5 11l2 2 2-2" />
    </>
  ),
  // A tray with something going in.
  stash: (
    <>
      <path d="M2 9v4.5h12V9M8 1.5v7.3M5.2 6L8 8.8 10.8 6" />
    </>
  ),
  // A list with one line picked.
  'choose-lines': (
    <>
      <path d="M7 3.5h7M7 8h7M7 12.5h7" />
      <rect x={1.8} y={2} width={3} height={3} rx={0.6} />
      <rect x={1.8} y={6.5} width={3} height={3} rx={0.6} className="accent" />
      <rect x={1.8} y={11} width={3} height={3} rx={0.6} />
    </>
  ),
  // One commit under a magnifying glass.
  'find-broken': (
    <>
      <circle cx={6.8} cy={6.8} r={4.8} />
      <path d="M10.4 10.4L14.2 14.2" />
      <circle cx={6.8} cy={6.8} r={1.7} className="accent" />
    </>
  ),
  // A folder with a line of commits of its own.
  worktree: (
    <>
      <path d="M1.8 13.2V2.8h4.5l1.6 2h6.3v8.4zM4.4 9h1.8M9.8 9h1.8" />
      <circle cx={8} cy={9} r={1.7} className="accent" />
    </>
  ),
  // A line of commits that moves on top of another one.
  'on-top': (
    <>
      <path d="M4 5v6M4 3h4.6" strokeDasharray="1.8 1.8" />
      <path d="M12 9v2M10 7l2-2 2 2" />
      {dot(4, 13)}
      {dot(12, 13)}
      <circle cx={12} cy={3} r={2} className="accent" />
    </>
  ),
  // A branch name that goes to an older commit.
  'move-branch': (
    <>
      <path d="M4 5v6" />
      {dot(4, 3)}
      {dot(4, 13, true)}
      <path d="M8 3h4.5v10H8.5M10.3 11l-2 2 2 2" />
    </>
  ),
  // A smaller repository inside a repository.
  submodule: (
    <>
      <path d="M13.5 6V2.5h-11v11H6" />
      <rect x={8} y={8} width={6.2} height={6.2} rx={1} className="accent" />
    </>
  ),
  undo: <path d="M6 3L3 6l3 3M3 6h6.2a3.7 3.7 0 010 7.4H6" />,
  redo: <path d="M10 3l3 3-3 3M13 6H6.8a3.7 3.7 0 000 7.4H10" />,
  // A crossed-out page. It must not look like undo, because it does the opposite of keeping work.
  'discard-changes': (
    <>
      <path d="M4 1.5h5L12.5 5v9.5H4z" />
      <path d="M6.4 7.6l3.6 3.6M10 7.6l-3.6 3.6" className="accent-line" />
    </>
  ),
  computer: (
    <>
      <rect x={2} y={2.8} width={12} height={8.2} rx={1.2} />
      <path d="M5.5 13.8h5M8 11v2.8" />
    </>
  ),
  remote: <path d="M4.6 12.6a3 3 0 01-.4-5.97 4 4 0 017.7.87 2.57 2.57 0 01-.3 5.1z" />,
} satisfies Record<string, ReactNode>;

export type GitIconName = keyof typeof GIT_ICONS;

/** What happened to a file, as a shape as well as a color. */
export const FILE_GLYPHS = {
  added: <path d="M8 5v6M5 8h6" />,
  untracked: <path d="M8 5v6M5 8h6" />,
  copied: <path d="M8 5v6M5 8h6" />,
  modified: <circle cx={8} cy={8} r={2} className="solid" />,
  deleted: <path d="M5 8h6" />,
  renamed: <path d="M4.8 8h6M8.6 5.6L11 8l-2.4 2.4" />,
  typechange: <path d="M5.2 5.4h5.6M8 5.4v5.4" />,
  conflicted: <path d="M8 4.6v4M8 11.2v.1" />,
} satisfies Record<string, ReactNode>;
