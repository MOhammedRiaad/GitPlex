import { describe, expect, it } from 'vitest';
import { branchNameConflict, branchNameProblem } from '../../src/shared/branchName';

describe('branchNameProblem', () => {
  it.each(['main', 'feature/login', 'fix-123', 'v1.2', 'a@b', 'données', 'UPPER_case', 'a.b/c.d'])(
    'accepts %s',
    (name) => expect(branchNameProblem(name)).toBeNull(),
  );

  it.each([
    ['', 'Enter a branch name'],
    ['my branch', 'spaces'],
    ['tab\there', 'spaces'],
    ['-x', 'start with a dash'],
    ['a..b', 'two dots'],
    ['a~1', '“~”'],
    ['a^', '“^”'],
    ['a:b', '“:”'],
    ['a?', '“?”'],
    ['a*', '“*”'],
    ['a[b', '“[”'],
    ['a\\b', '“\\”'],
    ['a\x01', 'control characters'],
    ['a@{1}', '“@{”'],
    ['@', '“@”'],
    ['HEAD', 'reserves'],
    ['/a', 'slash'],
    ['a/', 'slash'],
    ['a//b', 'slash'],
    ['a.', 'end with a dot'],
    ['.a', 'start with a dot'],
    ['a/.b', 'start with a dot'],
    ['a.lock', '.lock'],
    ['a.lock/b', '.lock'],
  ])('explains what’s wrong with %j', (name, reason) => {
    expect(branchNameProblem(name)).toContain(reason);
  });
});

describe('branchNameConflict', () => {
  it('allows an unused name', () => {
    expect(branchNameConflict('feature/b', ['main', 'feature/a'])).toBeNull();
  });

  it('allows a name that only shares its beginning', () => {
    expect(branchNameConflict('feature-2', ['feature'])).toBeNull();
  });

  it.each([
    ['main', 'already exists'],
    ['Main', 'upper and lower case'],
    ['main/fix', 'like a folder'],
    ['release', 'like a folder'],
  ])('refuses %s', (name, reason) => {
    expect(branchNameConflict(name, ['main', 'release/1.0'])).toContain(reason);
  });
});
