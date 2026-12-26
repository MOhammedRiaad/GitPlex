import { describe, expect, it } from 'vitest';
import { describeSync, fileSize, patchLines, plural, splitPath, timeAgo } from '../../webview/src/lib/format';
import { repoState } from '../helpers/state';

describe('timeAgo', () => {
  const now = 1_700_000_000_000;
  it.each([
    [5, 'just now'],
    [60, '1 minute ago'],
    [7200, '2 hours ago'],
    [86_400, 'yesterday'],
    [86_400 * 14, '2 weeks ago'],
    [86_400 * 400, 'last year'],
    [-7200, 'in 2 hours'],
  ])('%i seconds: %s', (seconds, expected) => {
    expect(timeAgo(now / 1000 - seconds, now)).toBe(expected);
  });
});

describe('describeSync', () => {
  const head = (overrides: object) => ({ ...repoState().head, ...overrides });
  it.each([
    [{}, true, 'Up to date with origin/main.'],
    [{ ahead: 1 }, true, 'You have 1 commit to push.'],
    [{ behind: 2 }, true, 'The remote has 2 new commits.'],
    [{ ahead: 2, behind: 1 }, true, 'You have 2 commits to push, and the remote has 1 new commit.'],
    [{ ahead: 2, behind: 1, replaced: 1 }, true, 'You changed the history of this branch. The remote still has the old version, with 1 commit that yours doesn’t have. Force push to replace it.'],
    [{ ahead: 2, behind: 2, replaced: 1 }, true, 'You have 2 commits to push, and the remote has 2 new commits.'],
    [{ ahead: 1, behind: 2, dropped: 1 }, true, 'Someone changed the history of this branch on the remote. You still have 1 commit from the old version, and pulling would bring it back.'],
    [{ ahead: 3, behind: 2, dropped: 2 }, true, 'Someone changed the history of this branch on the remote. Of your 3 commits to push, 2 are from the old version, and pulling would bring them back.'],
    [{ ahead: 3, behind: 2, dropped: 1 }, true, 'Someone changed the history of this branch on the remote. Of your 3 commits to push, 1 is from the old version, and pulling would bring it back.'],
    [{ upstream: null }, true, 'This branch is only on your computer.'],
    [{ upstreamGone: true }, true, '“origin/main” was deleted from the remote.'],
    [{ branch: null }, true, 'You’re looking at a commit, not working on a branch.'],
    [{}, false, 'This repository isn’t connected to a remote.'],
  ])('%j', (overrides, hasRemote, expected) => {
    expect(describeSync(head(overrides), hasRemote)).toBe(expected);
  });
});

describe('small helpers', () => {
  it('splits paths, including folders', () => {
    expect(splitPath('a/b/c.txt')).toEqual({ name: 'c.txt', folder: 'a/b' });
    expect(splitPath('c.txt')).toEqual({ name: 'c.txt', folder: '' });
    expect(splitPath('libs/vendor/')).toEqual({ name: 'vendor/', folder: 'libs' });
  });

  it('counts things', () => {
    expect([plural(1, 'file'), plural(0, 'file'), plural(2, 'match', 'matches')]).toEqual(['1 file', '0 files', '2 matches']);
  });
});

describe('the lines of a patch', () => {
  const file = (from: string, to: string, body: string) =>
    `diff --git a/x b/x\nindex 1..2 100644\n--- ${from}\n+++ ${to}\n@@ -1 +1 @@\n${body}\n`;

  it('don’t repeat the name of a single file', () => {
    expect(patchLines(file('a/x', 'b/x', '-old\n+diff --git a/y b/y'))).toEqual(['@@ -1 +1 @@', '-old', '+diff --git a/y b/y']);
  });

  it('come with a name for each of several files', () => {
    const patch = file('/dev/null', 'b/new', '+n') + file('a/gone', '/dev/null', '-g') + file('a/a b\t', 'b/a b\t', '--- a/z');
    expect(patchLines(patch)).toEqual(['new', '@@ -1 +1 @@', '+n', 'gone', '@@ -1 +1 @@', '-g', 'a b', '@@ -1 +1 @@', '--- a/z']);
  });
});

describe('fileSize', () => {
  it('formats small and ~1 MB sizes accurately', () => {
    expect(fileSize(512)).toBe('less than 1 KB');
    expect(fileSize(1_024_000)).toBe('1000 KB');
    expect(fileSize(1_048_576)).toBe('1.0 MB');
  });
});
