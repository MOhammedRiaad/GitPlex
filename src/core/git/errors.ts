import { hidePassword } from '../../shared/quote';

export type GitErrorKind =
  | 'auth'
  | 'network'
  | 'non-fast-forward'
  | 'stale-lease'
  | 'protected-branch'
  | 'would-overwrite'
  | 'conflicts'
  | 'locked'
  | 'identity'
  | 'not-merged'
  | 'diverged'
  | 'unrelated-histories'
  | 'checked-out-elsewhere'
  | 'nothing-to-commit'
  | 'hook'
  | 'signing'
  | 'unsafe-directory'
  | 'not-a-repository'
  | 'remote-missing'
  | 'tag-exists'
  | 'git-missing'
  | 'damaged'
  | 'too-large'
  | 'timeout'
  | 'cancelled'
  | 'unknown';

export interface FriendlyError {
  kind: GitErrorKind;
  message: string;
  suggestion?: string;
}

/** Raised for every git process that fails. `message` is safe to show; `stderr` has the raw output. */
export class GitError extends Error {
  readonly kind: GitErrorKind;
  readonly suggestion: string | undefined;

  constructor(
    friendly: FriendlyError,
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(friendly.message);
    this.name = 'GitError';
    this.kind = friendly.kind;
    this.suggestion = friendly.suggestion;
  }
}

const RULES: [RegExp, FriendlyError][] = [
  [
    /detected dubious ownership/i,
    {
      kind: 'unsafe-directory',
      message: 'Git doesn’t trust this folder because another user account owns it.',
      suggestion: 'If you trust it, run the “git config --global --add safe.directory” command shown in the log.',
    },
  ],
  [
    /not a git repository/i,
    { kind: 'not-a-repository', message: 'This folder isn’t a Git repository.' },
  ],
  [
    /must be run in a work tree/i,
    { kind: 'not-a-repository', message: 'This is a bare repository, which has no files to work on.' },
  ],
  [
    /\.lock'?: File exists|Another git process seems to be running/i,
    {
      kind: 'locked',
      message: 'Another Git command is using this repository.',
      suggestion: 'Wait for it to finish, then try again.',
    },
  ],
  [
    /Please tell me who you are|unable to auto-detect email address|empty ident name/i,
    {
      kind: 'identity',
      message: 'Git doesn’t know your name and email yet, and every commit needs them.',
      suggestion: 'Enter them under Project setup, then try again.',
    },
  ],
  [
    /stale info/i,
    {
      kind: 'stale-lease',
      message: 'The remote branch changed since you last fetched, so the force push was stopped.',
      suggestion: 'Fetch, look at the new commits, then decide whether to force push again.',
    },
  ],
  [
    /protected branch|GH006|pre-receive hook declined/i,
    {
      kind: 'protected-branch',
      message: 'The server doesn’t accept this push.',
      suggestion: 'The branch may be protected. Push to a new branch and open a pull request.',
    },
  ],
  [
    /\(already exists\)|tag already exists in the remote/i,
    {
      kind: 'tag-exists',
      message: 'The remote already has a tag with this name, for another commit.',
      suggestion: 'Create yours again under another name, because others may already use that one.',
    },
  ],
  [
    /\(non-fast-forward\)|\(fetch first\)|tip of your current branch is behind/i,
    {
      kind: 'non-fast-forward',
      message: 'The remote branch has commits you don’t have yet.',
      suggestion: 'Pull first, then push again.',
    },
  ],
  [
    /Not possible to fast-forward|Need to specify how to reconcile divergent branches/i,
    {
      kind: 'diverged',
      message: 'Both branches have new commits, so a fast-forward isn’t possible.',
      suggestion: 'Choose merge or rebase instead.',
    },
  ],
  [
    /refusing to merge unrelated histories/i,
    {
      kind: 'unrelated-histories',
      message: 'These branches have no common starting point, so Git won’t merge them.',
      suggestion: 'Check that this is the right remote and branch.',
    },
  ],
  [
    /Authentication failed|could not read (Username|Password)|Permission denied \(|terminal prompts disabled|HTTP 40[13]|error: 40[13]|Host key verification failed/i,
    {
      kind: 'auth',
      message: 'The remote didn’t accept your sign-in.',
      suggestion: 'Sign in once from a terminal with “git fetch”. Under Project setup, “Test” says more about what’s wrong.',
    },
  ],
  [
    /Could not resolve host|Connection (timed out|refused|reset)|unable to access|Network is unreachable|Operation timed out/i,
    {
      kind: 'network',
      message: 'The remote can’t be reached.',
      suggestion: 'Check your connection, VPN or proxy, then try again. Under Project setup, “Test” says more about what’s wrong.',
    },
  ],
  [
    /does not appear to be a git repository|Repository not found|No such remote|No configured push destination/i,
    {
      kind: 'remote-missing',
      message: 'The remote repository wasn’t found.',
      suggestion: 'Check the remote address and that you have access to it. Under Project setup, “Test” says more about what’s wrong.',
    },
  ],
  [
    /untracked working tree files? (?:.* )?would be (?:overwritten|removed) by/i,
    {
      kind: 'would-overwrite',
      message: 'This action brings in files that you already have here with other content, so nothing was done.',
      suggestion: 'Move or rename your copies, or commit them, then try again.',
    },
  ],
  [
    /: does not match index|already exists in (?:index|working directory)/,
    {
      kind: 'would-overwrite',
      message: 'You have changes or files of your own where this wants to write, so nothing was done.',
      suggestion: 'Commit or stash your changes, or move the files, then try again.',
    },
  ],
  [
    /would be overwritten by|contains modified or untracked files|cannot pull with rebase: You have unstaged changes|Your index contains uncommitted changes|cannot rebase: You have|not uptodate\. Cannot merge|Please commit your changes or stash them/i,
    {
      kind: 'would-overwrite',
      message: 'You have changes that this action would overwrite, so nothing was done.',
      suggestion: 'Commit or discard those changes, then try again.',
    },
  ],
  [
    /is not fully merged/i,
    {
      kind: 'not-merged',
      message: 'This branch has commits that aren’t merged anywhere else.',
      suggestion: 'Merge it first, or delete it anyway if you don’t need those commits.',
    },
  ],
  [
    /is already (checked out|used by worktree) at|checked out at/i,
    {
      kind: 'checked-out-elsewhere',
      message: 'This branch is open in another worktree.',
      suggestion: 'Close it there first, or work on it in that window.',
    },
  ],
  [
    /CONFLICT \(|Automatic merge failed|could not apply|unmerged (files|paths)|you need to resolve your current index first|fix conflicts/i,
    {
      kind: 'conflicts',
      message: 'Some files changed in both places and need your decision.',
      suggestion: 'Open each conflicted file and choose what to keep.',
    },
  ],
  [
    // Git before 2.28 always looks for “master” when nobody named a branch.
    /Unable to find (?:current )?\S+\/\S+ revision in submodule path/,
    {
      kind: 'remote-missing',
      message: 'Git didn’t find the branch to get the newest version from.',
      suggestion: 'Name it in the .gitmodules file, as in “branch = main”. From version 2.28 on, Git finds the main branch by itself.',
    },
  ],
  [
    /cannot (?:initialize sparse-checkout|disable sparse-checkout|set sparse-checkout patterns): You have unstaged changes/i,
    {
      kind: 'would-overwrite',
      message: 'This version of Git only hides folders, or shows them again, when there are no uncommitted changes.',
      suggestion: 'Commit or stash your changes first, or update Git.',
    },
  ],
  [
    /object file .+ is empty|corrupt loose object|\) is corrupt$|bad object HEAD|index file (?:corrupt|smaller than expected)|unable to read tree|pack checksum mismatch|cannot unpack [0-9a-f]+ from |missing object [0-9a-f]+ for |could not read [0-9a-f]{40,64}\b|failed to traverse parents of commit |^(?:fatal: |error: )?bad tag\b/im,
    {
      kind: 'damaged',
      message: 'Some of the data that Git keeps for this project is damaged.',
      suggestion: 'Under Project setup, “Check for damage” finds out what, and can often repair it.',
    },
  ],
  [
    /nothing to commit|nothing added to commit|no changes added to commit/i,
    { kind: 'nothing-to-commit', message: 'There’s nothing to commit.', suggestion: 'Stage some changes first.' },
  ],
  [
    /Hook already exists: /,
    {
      kind: 'hook',
      message: 'Git LFS couldn’t set itself up, because there’s already another check in its place.',
      suggestion: 'Add the Git LFS command to that check. The log shows which one it is.',
    },
  ],
  [
    /gpg failed to sign|signing failed|couldn't load public key|incorrect passphrase|no private key found|failed to write commit object.*sign/i,
    {
      kind: 'signing',
      message: 'Git couldn’t sign with your key, so nothing changed.',
      suggestion: 'If the key has a passphrase, add it with “ssh-add” first. You can turn signing off under Project setup.',
    },
  ],
  [
    /transport '\w+' not allowed/i,
    {
      kind: 'remote-missing',
      message: 'Git doesn’t download from this kind of address inside another repository.',
      suggestion: 'Use an address that starts with https:// or ssh://.',
    },
  ],
  [
    /hook (declined|failed|exited)|husky|pre-commit|commit-msg/i,
    {
      kind: 'hook',
      message: 'A check that runs in this repository (a Git hook) stopped the action.',
      suggestion: 'Read its output in the log, fix the problem, then try again.',
    },
  ],
];

/** Turns raw git output into a message that says what happened and what to do next. */
export function describeGitFailure(output: string): FriendlyError {
  for (const [pattern, friendly] of RULES) {
    if (pattern.test(output)) return friendly;
  }
  const line = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^(fatal|error):/i.test(l));
  return {
    kind: 'unknown',
    message: line ? `Git reported: ${hidePassword(line.replace(/^(fatal|error):\s*/i, ''))}` : 'Git couldn’t finish this action.',
    suggestion: 'The log has the full output.',
  };
}
