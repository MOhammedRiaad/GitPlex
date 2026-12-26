import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyBlocks, type Block, chooseCommit, linesOf, mapLines, placeIn, readBlocks, showBlock, splitByOwner } from '../../src/core/git/spread';
import type { PatchLine } from '../../src/core/git/patch';

const line = (mark: PatchLine['mark'], text: string, noNewline = false): PatchLine => ({ mark, text, noNewline });
const block = (at: number, removed: string[], added: string[]): Block => ({ at, removed, added });

describe('the changes of a file', () => {
  it('are apart when there’s a line between them', () => {
    const lines = [line(' ', 'a'), line('-', 'b'), line('+', 'B'), line(' ', 'c'), line('+', 'new'), line(' ', 'd'), line('-', 'e', true)];
    expect(readBlocks({ hunks: [{ oldStart: 4, newStart: 4, heading: '', lines }] })).toEqual([block(5, ['b\n'], ['B\n']), block(7, [], ['new\n']), block(8, ['e'], [])]);
  });

  it('can be at the start of an empty file', () => {
    expect(readBlocks({ hunks: [{ oldStart: 0, newStart: 1, heading: '', lines: [line('+', 'a')] }] })).toEqual([block(1, [], ['a\n'])]);
  });

  it('can be shown', () => {
    expect(showBlock(block(1, ['a\r\n'], ['caf\xc3\xa9\n', 'end']))).toEqual(['-a', '+café', '+end']);
  });
});

describe('where lines were before', () => {
  it.each([
    ['nothing changed', '', 3, [0, 1, 2, 3]],
    ['a line was added', '@@ -1,0 +2 @@', 4, [0, 1, 0, 2, 3]],
    ['lines were added at the start', '@@ -0,0 +1,2 @@', 3, [0, 0, 0, 1]],
    ['lines went away', '@@ -2,2 +1,0 @@', 3, [0, 1, 4, 5]],
    ['a line was replaced by two', '@@ -2 +2,2 @@', 4, [0, 1, 0, 0, 3]],
    ['there are two changes', '@@ -1 +0,0 @@\n-a\n@@ -3,0 +3 @@\n+b', 4, [0, 2, 3, 0, 4]],
  ])('when %s', (_, diff, count, expected) => {
    expect(mapLines(diff, count)).toEqual(expected);
  });

  it('finds a place only when everything around is there', () => {
    const map = [0, 1, 3, 4, 0, 5];
    expect(placeIn(block(2, ['b\n', 'c\n'], []), map, 5)).toBe(3);
    expect(placeIn(block(1, ['a\n', 'b\n'], []), map, 5)).toBeNull();
    expect(placeIn(block(4, ['x\n'], []), map, 5)).toBeNull();
    expect(placeIn(block(3, [], ['n\n']), map, 5)).toBe(4);
    expect(placeIn(block(1, [], ['n\n']), map, 5)).toBe(1);
    expect(placeIn(block(5, [], ['n\n']), map, 5)).toBeNull();
    expect(placeIn(block(1, [], ['n\n']), [0, 0], 1)).toBeNull();
  });

  it('keeps a line without a line break at the end', () => {
    expect(placeIn(block(2, ['b\n'], ['B']), [0, 1, 2], 2)).toBe(2);
    expect(placeIn(block(2, ['b\n'], ['B']), [0, 1, 2], 3)).toBeNull();
    expect(placeIn(block(3, [], ['B']), [0, 1, 2], 2)).toBe(3);
  });
});

describe('putting changes in', () => {
  it('doesn’t move the others', () => {
    const lines = linesOf('a\nb\nc\nd');
    expect(applyBlocks(lines, [{ place: 1, block: block(1, [], ['0\n']) }, { place: 2, block: block(2, ['b\n'], []) }, { place: 4, block: block(4, ['d'], ['D\n', 'E']) }])).toBe('0\na\nc\nD\nE');
    expect(lines).toHaveLength(4);
  });

  it('keeps every byte of a file', async () => {
    await fc.assert(fc.property(fc.array(fc.constantFrom('a', '\n', '\r', '\xff')), (parts) => {
      const content = parts.join('');
      expect(applyBlocks(linesOf(content), [])).toBe(content);
    }));
  });
});

describe('the commit that a change goes to', () => {
  const rank = new Map([['new', 0], ['mid', 1], ['old', 2]]);
  const owners = [undefined, 'old', 'mid', 'far', 'new'];
  it.each([
    ['the one that wrote the line', block(1, ['a'], ['b']), 2],
    ['the newest of several', block(1, ['a', 'b'], []), 1],
    ['the one that’s known', block(2, ['a', 'b'], []), 1],
    ['none when it’s too old', block(3, ['a'], []), null],
    ['the newest around new lines', block(2, [], ['n']), 1],
    ['the only one at the start', block(1, [], ['n']), 2],
    ['the only one at the end', block(5, [], ['n']), 0],
    ['none when a line next to it is too old', block(4, [], ['n']), null],
  ])('is %s', (_, change, expected) => {
    expect(chooseCommit(change, owners, rank)).toBe(expected);
  });

  it('can differ for lines next to each other', () => {
    expect(splitByOwner(block(1, ['a', 'b', 'c'], ['A', 'B', 'C']), [undefined, 'old', 'old', 'mid'])).toEqual([block(1, ['a', 'b'], ['A', 'B']), block(3, ['c'], ['C'])]);
    expect(splitByOwner(block(2, ['b', 'c'], []), owners)).toEqual([block(2, ['b'], []), block(3, ['c'], [])]);
    const unclear = block(1, ['a', 'b'], ['A', 'B', 'C']);
    expect(splitByOwner(unclear, owners)).toEqual([unclear]);
  });

  it('is none in an empty file', () => {
    expect(chooseCommit(block(1, [], ['n']), [], rank)).toBeNull();
  });
});
