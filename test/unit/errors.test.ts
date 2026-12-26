import { describe, expect, it } from 'vitest';
import { describeGitFailure, GitError } from '../../src/core/git/errors';

describe('describeGitFailure', () => {
  it.each([
    ['auth', "fatal: Authentication failed for 'https://example.com/x.git/'"],
    ['auth', 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'],
    ['auth', "fatal: could not read Username for 'https://github.com': terminal prompts disabled"],
    ['auth', "fatal: unable to access 'https://x/': The requested URL returned error: 403"],
    ['network', "fatal: unable to access 'https://x/': Could not resolve host: x"],
    ['network', 'ssh: connect to host x port 22: Connection timed out'],
    ['non-fast-forward', ' ! [rejected]        main -> main (fetch first)'],
    ['non-fast-forward', ' ! [rejected]        main -> main (non-fast-forward)'],
    ['stale-lease', ' ! [rejected]        main -> main (stale info)'],
    ['protected-branch', 'remote: error: GH006: Protected branch update failed for refs/heads/main.'],
    ['would-overwrite', 'error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt'],
    ['would-overwrite', 'error: cannot pull with rebase: You have unstaged changes.'],
    ['would-overwrite', "error: Untracked working tree file 'config/.env' would be overwritten by merge."],
    ['conflicts', 'CONFLICT (content): Merge conflict in a.txt\nAutomatic merge failed; fix conflicts'],
    ['locked', "fatal: Unable to create '/x/.git/index.lock': File exists."],
    ['identity', '*** Please tell me who you are.'],
    ['not-merged', "error: The branch 'x' is not fully merged."],
    ['diverged', 'fatal: Not possible to fast-forward, aborting.'],
    ['unrelated-histories', 'fatal: refusing to merge unrelated histories'],
    ['checked-out-elsewhere', "fatal: 'x' is already used by worktree at '/y'"],
    ['remote-missing', "fatal: Needed a single revision\nUnable to find current origin/master revision in submodule path 'libs/library'"],
    ['would-overwrite', 'error: cannot initialize sparse-checkout: You have unstaged changes.'],
    ['would-overwrite', 'error: cannot disable sparse-checkout: You have unstaged changes.'],
    ['damaged', 'error: object file .git/objects/84/1adc is empty\nfatal: loose object 841adc (stored in .git/objects/84/1adc) is corrupt'],
    ['damaged', 'fatal: .git/index: index file smaller than expected'],
    ['damaged', 'error: bad signature 0x67617262\nfatal: index file corrupt'],
    ['damaged', 'fatal: missing object 841adc1e6e0f for refs/heads/main'],
    ['damaged', 'fatal: bad tag'],
    ['damaged', 'error: Could not read 0c537b23bb6c380713f03b2a4b6753883215a468'],
    ['damaged', 'error: Could not read 0c537b23bb6c380713f03b2a4b6753883215a468\nfatal: Failed to traverse parents of commit 9069b364e36f04fa6af726115c06e878cc4b96fa'],
    ['damaged', 'fatal: bad object HEAD'],
    ['damaged', 'fatal: unable to read tree 841adc1e6e0f'],
    ['nothing-to-commit', 'nothing to commit, working tree clean'],
    ['hook', 'husky - pre-commit script failed (code 1)'],
    ['unsafe-directory', "fatal: detected dubious ownership in repository at '/x'"],
    ['not-a-repository', 'fatal: not a git repository (or any of the parent directories): .git'],
    ['remote-missing', "fatal: 'origin' does not appear to be a git repository"],
  ])('recognises %s', (kind, output) => {
    const friendly = describeGitFailure(output);
    expect(friendly.kind).toBe(kind);
    expect(friendly.message).not.toMatch(/fatal|error:/);
  });

  it('quotes Git when it doesn’t know the problem', () => {
    expect(describeGitFailure('hint: x\nfatal: something odd happened\n')).toMatchObject({
      kind: 'unknown',
      message: 'Git reported: something odd happened',
    });
  });

  it('still says something when Git printed nothing', () => {
    expect(describeGitFailure('').message).toBe('Git couldn’t finish this action.');
  });
});

describe('GitError', () => {
  it('keeps the details for the log', () => {
    const error = new GitError({ kind: 'auth', message: 'No', suggestion: 'Sign in' }, ['push'], 128, 'raw');
    expect(error).toMatchObject({ kind: 'auth', message: 'No', suggestion: 'Sign in', exitCode: 128, stderr: 'raw' });
    expect(error).toBeInstanceOf(Error);
  });
});
