import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { excerpt, parseMatches } from '../../src/core/git/searchFiles';

const plain = { matchCase: false, pattern: false };

describe('lines that Git found', () => {
  it('can have colons and odd names', () => {
    expect(parseMatches('abc:dir/a:1.txt\x001\x00one: two\nabc:b\x0012\x00\r\nabc:c\nd\x003\x00x', 'abc:')).toEqual([
      { path: 'dir/a:1.txt', line: 1, text: 'one: two' },
      { path: 'b', line: 12, text: '' },
      { path: 'c\nd', line: 3, text: 'x' },
    ]);
    expect(parseMatches('', 'abc:')).toEqual([]);
    expect(parseMatches('cut off', 'abc:')).toEqual([]);
  });

  it('get cut around the match', () => {
    const long = `${'a'.repeat(500)}Needle${'b'.repeat(500)}`;
    const found = excerpt(long, { ...plain, query: 'needle' });
    expect(found.text.length).toBeLessThan(310);
    expect(found).toMatchObject({ text: expect.stringMatching(/^…a{60}Needleb+…$/) as string, start: 61, end: 67 });
    expect(excerpt('x'.repeat(301), { ...plain, query: 'y' }).text).toBe(`${'x'.repeat(300)}…`);
    expect(excerpt('a needle', { query: 'n.*', matchCase: false, pattern: true })).toEqual({ text: 'a needle' });
    // This letter becomes two in lower case.
    expect(excerpt('İ needle', { ...plain, query: 'needle' })).toEqual({ text: 'İ needle' });
    const wide = 'q'.repeat(400);
    expect(excerpt(`${wide} end`, { ...plain, query: wide })).toMatchObject({ start: 0, end: 400 });
  });

  it('always mark the text that was searched', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 700 }), fc.string({ minLength: 1, maxLength: 20 }), fc.string({ maxLength: 700 }), (before, query, after) => {
        const found = excerpt(before + query + after, { query, matchCase: true, pattern: false });
        expect('start' in found && found.text.slice(found.start, found.end)).toBe(query);
      }),
    );
  });
});
