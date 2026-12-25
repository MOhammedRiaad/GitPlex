import { describe, expect, it } from 'vitest';
import { parseBlame, unquote } from '../../src/core/git/blame';
import { parseRemotes } from '../../src/core/git/remotes';
import { identityFrom, parseSettings, preferencesFrom } from '../../src/core/git/settings';
import { parseHistorySize } from '../../src/core/git/space';
import { OID } from '../helpers/state';

describe('settings', () => {
  it('take the last value, and a name alone means yes', () => {
    const settings = parseSettings('user.name\nOld\0rerere.enabled\0user.name\nTwo\nlines\0');
    expect([...settings]).toEqual([['user.name', 'Two\nlines'], ['rerere.enabled', 'true']]);
    expect(parseSettings('').size).toBe(0);
  });

  it('tell whether a preference is on', () => {
    const read = (output: string, platform: NodeJS.Platform = 'linux') => {
      const all = parseSettings(output);
      return Object.fromEntries(preferencesFrom({ all, own: new Map() }, platform).map(({ name, enabled }) => [name, enabled]));
    };
    expect(read('')).toEqual({ rememberConflicts: false, showOriginal: false, pruneBranches: false, pushTags: false });
    expect(read('fetch.prune\nYes\0push.followtags\n1\0merge.conflictstyle\nzdiff3\0rerere.enabled\noff\0')).toEqual({
      rememberConflicts: false,
      showOriginal: true,
      pruneBranches: true,
      pushTags: true,
    });
    expect(read('core.longpaths\ntrue\0', 'win32')).toMatchObject({ longPaths: true });
  });

  it('treat an empty name as missing', () => {
    expect(identityFrom({ all: parseSettings('user.name\n\0user.email\na@b\0'), own: parseSettings('user.email\na@b\0') })).toEqual({
      name: null,
      email: 'a@b',
      own: true,
    });
  });
});

it('remotes can have several addresses, dots in their name, or none', () => {
  const output = 'remote.a.b.url\nfirst\0remote.a.b.url\nsecond\0remote.x.url\ny\0remote.x.pushurl\ny\0';
  expect(parseRemotes(['a.b', 'x', 'empty'], output)).toEqual([
    { name: 'a.b', url: 'first', hasPassword: false, pushUrl: null },
    { name: 'x', url: 'y', hasPassword: false, pushUrl: null },
    { name: 'empty', url: '', hasPassword: false, pushUrl: null },
  ]);
});

it('the size of the history adds up', () => {
  expect(parseHistorySize('count: 3\nsize: 10\nin-pack: 5\npacks: 1\nsize-pack: 20\nprune-packable: 0\ngarbage: 0\nsize-garbage: 1\n')).toBe(31 * 1024);
  expect(parseHistorySize('')).toBe(0);
});

describe('blame output', () => {
  it('keeps versions apart when one commit touched two files', () => {
    const [a, b] = [OID('a'), OID('b')];
    const output = [
      `${a} 1 1 1`, 'author Ada', 'author-mail <ada@example.com>', 'author-time 5', 'summary Move', `previous ${b} old.txt`, 'filename one.txt', '\tx',
      `${a} 7 2 2`, 'filename two.txt', '\ty', `${a} 8 3`, '\t\tz\r',
      '',
    ].join('\n');
    expect(parseBlame(output)).toEqual({
      commits: { [a]: { oid: a, author: 'Ada', email: 'ada@example.com', date: 5, subject: 'Move' } },
      blocks: [
        { commit: a, first: 1, lines: ['x'], original: { path: 'one.txt', first: 1 }, previous: { commit: b, path: 'old.txt' } },
        { commit: a, first: 2, lines: ['y', '\tz'], original: { path: 'two.txt', first: 7 }, previous: null },
      ],
    });
  });

  it.each([
    ['plain name.txt', 'plain name.txt'],
    ['"\\303\\274n.txt"', 'ün.txt'],
    ['"a\\"b\\\\c\\n.txt"', 'a"b\\c\n.txt'],
  ])('reads the name %s', (name, expected) => {
    expect(unquote(name)).toBe(expected);
  });
});
