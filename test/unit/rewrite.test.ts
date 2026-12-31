import { describe, expect, it } from 'vitest';
import { parseRangeDiff, readParts } from '../../src/core/git/rewrite';

const [A, B, C] = ['a', 'b', 'c'].map((digit) => digit.repeat(40)) as [string, string, string];

describe('what git range-diff prints', () => {
  it('has a line for each pair, with or without what’s different', () => {
    const output = [
      ` 1:  ${A} = 11:  ${B} The same`,
      ` 2:  ${B} !  1:  ${C} Changed = 1:  2`,
      '    @@',
      '      ## Commit message ##',
      '    -    Old',
      `     1:  ${A} = 2:  ${B} only looks like a pair\r`,
      ` 3:  ${C} <  -:  ${'-'.repeat(40)} Gone`,
      ` -:  ------- > 12:  abc1234 New`,
      '',
    ].join('\n');
    expect(parseRangeDiff(output)).toEqual([
      { before: A, after: B, lines: [] },
      { before: B, after: C, lines: ['@@', '  ## Commit message ##', '-    Old', ` 1:  ${A} = 2:  ${B} only looks like a pair`] },
      { before: C, after: null, lines: [] },
      { before: null, after: 'abc1234', lines: [] },
    ]);
    expect(parseRangeDiff('')).toEqual([]);
  });
});

describe('what’s different in a commit', () => {
  it('is only what one version adds or removes', () => {
    expect(
      readParts([
        '@@',
        '  ## Metadata ##',
        '-Author: Ada <ada@example.com>',
        '+Author: Bob <bob@example.com>',
        ' ',
        '  ## Commit message ##',
        '-    Old title',
        '+    New title',
        '+',
        '  ## dir/a b.txt ##',
        '-@@ dir/a b.txt: one',
        '+@@ dir/a b.txt: two',
        '- around before',
        '+ around after',
        '  in both',
        ' +added by both',
        '-+added before',
        '++added after',
        '+-deleted after',
        '-\\ No newline at end of file',
      ]),
    ).toEqual([
      {
        path: null,
        binary: false,
        more: 0,
        lines: [
          { side: 'before', text: 'Author: Ada <ada@example.com>' },
          { side: 'after', text: 'Author: Bob <bob@example.com>' },
          { side: 'before', text: 'Old title' },
          { side: 'after', text: 'New title' },
        ],
      },
      {
        path: 'dir/a b.txt',
        binary: false,
        more: 0,
        lines: [
          { side: 'before', text: '+added before' },
          { side: 'after', text: '+added after' },
          { side: 'after', text: '-deleted after' },
          { side: 'before', text: '\\ No newline at end of file' },
        ],
      },
    ]);
  });

  it('says when a file is created, deleted or renamed in only one version', () => {
    expect(
      readParts(['- ## a (new) ##', '+ ## a ##', '- ## b (deleted) ##', '- ## c => d ##', '-+x', '+ ## e (mode change 100644 => 100755) ##', '  ## f (new) ##']).map(({ path, lines }) => [path, ...lines.map(({ text }) => text)]),
    ).toEqual([
      ['a', 'creates this file'],
      ['b', 'deletes this file'],
      ['c → d', '+x'],
      ['e', 'changes whether this file can be run'],
    ]);
  });

  it('leaves nothing for changes that only have other lines around them', () => {
    expect(readParts(['@@', '  ## a ##', '-@@ a: x', '+@@ a: y', '- 1', '+ 2', ' +3'])).toEqual([]);
  });

  it('tells when the same lines change in another file', () => {
    const read = (lines: string[]) => readParts(lines).map(({ path, lines: own }) => [path, ...own.map(({ side, text }) => `${side} ${text}`)]);
    expect(read(['- ## a ##', '+ ## b ##', '  @@', '  -1', '  +2'])).toEqual([['a', 'before changes this file'], ['b', 'after changes this file']]);
    expect(read(['- ## a => b ##', '+ ## b ##', '  @@', '  +2'])).toEqual([['a → b', 'before renames this file'], ['b', 'after changes this file']]);
    // A file that only one of them changes, and that Git shows no lines for.
    expect(read(['  ## a ##', '  +1', '+ ## picture ##', '+ Binary files differ'])).toEqual([['picture', 'after changes this file']]);
  });

  it('puts lines with the file that they’re from', () => {
    const parts = readParts(['- ## a ##', '+ ## b ##', '  @@', '-+one', '++two']);
    expect(parts.map(({ path, lines }) => [path, ...lines.map(({ text }) => text)])).toEqual([['a', '+one'], ['b', '+two']]);
  });

  it('stays short', () => {
    const [part] = readParts(['  ## a ##', ...Array.from({ length: 250 }, () => `++${'x'.repeat(1000)}`)]);
    expect(part).toMatchObject({ more: 50 });
    expect(part!.lines).toHaveLength(200);
    expect(part!.lines[0]!.text).toHaveLength(401);
  });
});
