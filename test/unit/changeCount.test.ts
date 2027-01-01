import { describe, expect, it } from 'vitest';
import { parseStatus } from '../../src/core/git/parsers';
import { changeCount } from '../../src/shared/changeCount';
import type { FileChange } from '../../src/shared/types';

const files = (...paths: string[]): FileChange[] => paths.map((path) => ({ path, kind: 'modified' }));
const five = ['a', 'b', 'c', 'd', 'e'];
const count = (staged: string[], unstaged: string[], conflicted: string[] = [], repository?: string) =>
  changeCount({ staged: files(...staged), unstaged: files(...unstaged), conflicted: files(...conflicted) }, repository);

describe('the number of changed files', () => {
  it('is nothing without changes', () => {
    expect(count([], [])).toBeNull();
    expect(count([], [], [], 'shop')).toBeNull();
  });

  it.each([
    [[], ['a'], [], '1 changed file'],
    [[], five, [], '5 changed files'],
    [['a', 'b'], ['c', 'd', 'e'], [], '5 changed files, 2 of them staged'],
    [five, [], [], '5 changed files, all staged'],
    [['a'], [], [], '1 changed file, staged'],
    [[], ['b', 'c', 'd', 'e'], ['a'], '5 changed files, 1 with a conflict'],
    [[], ['c', 'd', 'e'], ['a', 'b'], '5 changed files, 2 with conflicts'],
    [[], [], ['a'], '1 changed file, with a conflict'],
    [['a', 'b'], ['c'], ['d', 'e'], '5 changed files, 2 of them staged, 2 with conflicts'],
    [['a', 'b', 'c', 'd'], [], ['e'], '5 changed files, 4 of them staged, 1 with a conflict'],
  ])('says %#: %j, %j and %j', (staged, unstaged, conflicted, tooltip) => {
    expect(count(staged, unstaged, conflicted)).toEqual({ value: new Set([...staged, ...unstaged, ...conflicted]).size, tooltip });
  });

  it('counts a file once, however many lists it is in', () => {
    expect(count(['a'], ['a'], ['a'])).toEqual({ value: 1, tooltip: '1 changed file, with a conflict' });
    expect(count(['a', 'b'], ['a'])).toEqual({ value: 2, tooltip: '2 changed files, 1 of them staged' });
  });

  it('doesn’t call a file staged that was edited again after staging', () => {
    expect(count(['a'], ['a'])).toEqual({ value: 1, tooltip: '1 changed file' });
  });

  it('counts a renamed file once, also after it was edited again', () => {
    const renamed = '2 RM N... 100644 100644 100644 1111 1111 R100 new name.txt\0old name.txt\0';
    expect(changeCount(parseStatus(renamed))).toEqual({ value: 1, tooltip: '1 changed file' });
    expect(changeCount(parseStatus(renamed.replace(' RM ', ' R. ')))).toEqual({ value: 1, tooltip: '1 changed file, staged' });
  });

  it('names the repository when one is given, with hidden characters marked', () => {
    expect(count([], five, [], 'shop')?.tooltip).toBe('5 changed files in shop');
    expect(count(['a'], [], [], 'shop')?.tooltip).toBe('1 changed file in shop, staged');
    expect(count([], ['a'], [], 'pohs\u202E')?.tooltip).toBe('1 changed file in pohs‹U+202E›');
  });

  it('tells odd names apart', () => {
    const names = ['a', 'a ', 'A', '"a"', 'a\nb', '-a', '__proto__', 'constructor', 'naïve', 'a\u200B'];
    expect(count([], names)?.value).toBe(names.length);
  });
});
