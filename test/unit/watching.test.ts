import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GIT_FILES, isInsideGitFolder, isOwnGitFile } from '../../src/host/watching';

describe('deciding which file changes matter', () => {
  // A folder name like this once made every change look like our own.
  const root = join('/work', 'gitplex-project');

  it('separates the .git folder from the project', () => {
    expect(isInsideGitFolder(root, join(root, '.git', 'index'))).toBe(true);
    expect(isInsideGitFolder(root, join(root, 'src', 'a.ts'))).toBe(false);
    expect(isInsideGitFolder(root, join(root, '.github', 'ci.yml'))).toBe(false);
  });

  it('watches everything the interface shows, in a pattern without nested groups', () => {
    expect(GIT_FILES).toMatch(/^\{[^{}]+\}$/);
    for (const name of ['HEAD', 'MERGE_HEAD', 'BISECT_LOG', 'refs/**', 'reftable/**', 'logs/refs/stash', 'worktrees/*/HEAD', 'info/sparse-checkout', 'hooks/*']) {
      expect(GIT_FILES.slice(1, -1).split(',')).toContain(name);
    }
  });

  it('notices when a whole folder goes away', () => {
    for (const name of ['worktrees', 'worktrees/*', 'hooks', 'rebase-merge', 'rebase-apply']) expect(GIT_FILES.slice(1, -1).split(',')).toContain(name);
  });

  it('ignores locks, temporary indexes and restore point refs', () => {
    expect(isOwnGitFile(join(root, '.git', 'index.lock'))).toBe(true);
    expect(isOwnGitFile(join(root, '.git', 'gitplex-index-123'))).toBe(true);
    expect(isOwnGitFile(join(root, '.git', 'refs', 'worktree', 'gitplex', '000001700000000'))).toBe(true);
    expect(isOwnGitFile(join(root, '.git', 'refs', 'heads', 'gitplex'))).toBe(false);
    expect(isOwnGitFile(join(root, '.git', 'HEAD'))).toBe(false);
  });
});
