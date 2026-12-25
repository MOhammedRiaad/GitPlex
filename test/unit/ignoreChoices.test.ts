import { describe, expect, it } from 'vitest';
import { withLine } from '../../src/core/git/ignoring';
import { ignoreChoices } from '../../src/shared/ignoreChoices';

const patterns = (path: string) => ignoreChoices(path).map(({ pattern }) => pattern);

describe('ways to ignore a file', () => {
  it('go from exact to broad', () => {
    expect(ignoreChoices('logs/app/debug.log').map(({ pattern, label }) => [pattern, label])).toEqual([
      ['/logs/app/debug.log', 'Only this file'],
      ['*.log', 'Every .log file'],
      ['debug.log', 'Every file named debug.log'],
      ['/logs/app/', 'Everything in logs/app'],
      ['/logs/', 'Everything in logs'],
    ]);
    expect(ignoreChoices('app/node_modules/').map(({ pattern, label }) => [pattern, label])).toEqual([
      ['/app/node_modules/', 'Only this folder'],
      ['node_modules/', 'Every folder named node_modules'],
      ['/app/', 'Everything in app'],
    ]);
  });

  it('don’t take a hidden file for a kind of file', () => {
    expect(patterns('.env')).toEqual(['/.env', '.env']);
    expect(patterns('.env.local')).toEqual(['/.env.local', '*.local', '.env.local']);
    expect(patterns('LICENSE')).toEqual(['/LICENSE', 'LICENSE']);
    expect(patterns('odd.')).toEqual(['/odd.', 'odd.']);
  });

  it('make special characters mean themselves', () => {
    expect(patterns('[a]*?.txt')).toEqual(['/\\[a]\\*\\?.txt', '*.txt', '\\[a]\\*\\?.txt']);
    expect(patterns('#notes')).toEqual(['/#notes', '\\#notes']);
    expect(patterns('!important')).toEqual(['/!important', '\\!important']);
    expect(patterns('end  ')).toEqual(['/end\\ \\ ', 'end\\ \\ ']);
    expect(patterns('a\\b')).toEqual(['/a\\\\b', 'a\\\\b']);
  });

  it('don’t exist for names with line breaks', () => {
    for (const path of ['a\nb', 'a\r', '', '/']) expect(ignoreChoices(path)).toEqual([]);
  });

  it('tell which other files they’re about', () => {
    const [only, kind, name, folder] = ignoreChoices('logs/debug.log');
    expect(['logs/debug.log', 'debug.log'].map(only!.matches)).toEqual([true, false]);
    expect(['a.log', 'x/a.log', 'a.log.txt'].map(kind!.matches)).toEqual([true, true, false]);
    expect(['debug.log', 'debug.log/inside', 'x-debug.log'].map(name!.matches)).toEqual([true, true, false]);
    expect(['logs/a', 'logs2/a', 'x/logs/a'].map(folder!.matches)).toEqual([true, false, false]);
    const [, named] = ignoreChoices('a/build/');
    expect(['build/x', 'q/build/x/y', 'build'].map(named!.matches)).toEqual([true, true, false]);
  });
});

describe('adding a line', () => {
  it.each([
    [null, 'x\n'],
    ['', 'x\n'],
    ['a\n', 'a\nx\n'],
    ['a', 'a\nx\n'],
    ['a\r\nb', 'a\r\nb\r\nx\r\n'],
  ])('to %j', (before, after) => {
    expect(withLine(before === null ? null : Buffer.from(before), 'x').toString()).toBe(after);
  });
});
