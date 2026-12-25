import { describe, expect, it } from 'vitest';
import { type Conflict, countPlaces, parseConflicts, settle, toConflictFile } from '../../src/core/git/conflictFile';

const read = (text: string, endless: Partial<Conflict['endless']> = {}, size?: number): Conflict => {
  const parts = parseConflicts(text, size);
  if (parts === null) throw new Error('Unclear');
  return { id: '0'.repeat(16), parts, endless: { ours: false, theirs: false, ...endless } };
};
const one = 'top\n<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> other\nend\n';

describe('reading conflict marks', () => {
  it('finds both sides and what’s around them', () => {
    expect(read(one).parts).toEqual([['top\n'], { line: 2, ours: ['mine\n'], base: null, theirs: ['yours\n'] }, ['end\n']]);
  });

  it('finds the version before both changes, with marks of its own inside', () => {
    const nested = '<<<<<<< HEAD\nmine\n||||||| merged common ancestors\n<<<<<<<<< Temporary\nx\n=========\ny\n>>>>>>>>> Temporary\n=======\nyours\n>>>>>>> other\n';
    expect(read(nested).parts).toEqual([
      {
        line: 1,
        ours: ['mine\n'],
        base: ['<<<<<<<<< Temporary\n', 'x\n', '=========\n', 'y\n', '>>>>>>>>> Temporary\n'],
        theirs: ['yours\n'],
      },
    ]);
  });

  it.each([
    ['a side is empty', '<<<<<<< HEAD\n=======\nyours\n>>>>>>> other\n'],
    ['marks have no names', '<<<<<<<\nmine\n=======\n>>>>>>>\n'],
    ['lines end the Windows way', '<<<<<<< HEAD\r\nmine\r\n=======\r\nyours\r\n>>>>>>> other\r\n'],
    ['the last mark ends the file', '<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> other'],
  ])('works when %s', (_when, text) => {
    expect(countPlaces(read(text))).toBe(1);
    expect(settle(text, read(text), [null])).toBe(text);
  });

  it.each([
    ['nothing ends it', '<<<<<<< HEAD\nmine\n=======\nyours\n'],
    ['nothing separates the sides', '<<<<<<< HEAD\nmine\n>>>>>>> other\n'],
    ['the end has no start', 'mine\n>>>>>>> other\n'],
    ['a heading in the text looks like a mark', '<<<<<<< HEAD\nTitle\n=======\nText\n=======\nTitle\n>>>>>>> other\n'],
    ['another one starts inside', '<<<<<<< HEAD\n<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> other\n'],
    ['the version before both changes comes twice', '<<<<<<< a\n||||||| b\n||||||| b\n=======\n>>>>>>> c\n'],
    ['the version before both changes comes last', '<<<<<<< a\n=======\n||||||| b\n>>>>>>> c\n'],
  ])('doesn’t guess when %s', (_when, text) => expect(parseConflicts(text)).toBeNull());

  it.each([
    ['a heading', 'Title\n=======\nText\n'],
    ['longer marks', '<<<<<<<< a\n>>>>>>>> b\n'],
    ['marks inside a line', 'a <<<<<<< b\n<<<<<<<x\n'],
    ['nothing at all', ''],
  ])('leaves other text alone: %s', (_what, text) => {
    expect(countPlaces(read(text))).toBe(0);
    expect(settle(text, read(text), [])).toBe(text);
  });

  it('knows marks of another length', () => {
    const text = '<<<<<<<<<< HEAD\nTitle\n=======\n==========\nyours\n>>>>>>>>>> other\n';
    expect(settle(text, read(text, {}, 10), ['ours'])).toBe('Title\n=======\n');
  });
});

describe('settling places', () => {
  it.each([
    ['ours', 'top\nmine\nend\n'],
    ['theirs', 'top\nyours\nend\n'],
    ['ours-theirs', 'top\nmine\nyours\nend\n'],
    ['theirs-ours', 'top\nyours\nmine\nend\n'],
    [null, one],
  ] as const)('writes %s', (choice, result) => expect(settle(one, read(one), [choice])).toBe(result));

  it('keeps the marks of places without a choice, exactly', () => {
    const base = '<<<<<<< a\r\n1\r\n||||||| b\r\n0\r\n=======\r\n2\r\n>>>>>>> c\r\n';
    const text = `${one}${base}${one}`;
    expect(settle(text, read(text), ['ours', null, 'theirs'])).toBe(`top\nmine\nend\n${base}top\nyours\nend\n`);
    expect(settle(text, read(text), [null, 'theirs'])).toBe(`${one}2\r\n${one}`);
  });

  it('ends the file as the chosen side does', () => {
    const text = 'top\n<<<<<<< a\nmine\n=======\nyours\n>>>>>>> b\n';
    const conflict = read(text, { ours: true });
    expect(settle(text, conflict, ['ours'])).toBe('top\nmine');
    expect(settle(text, conflict, ['theirs'])).toBe('top\nyours\n');
    expect(settle(text, conflict, ['theirs-ours'])).toBe('top\nyours\nmine');
    expect(settle(text, conflict, ['ours-theirs'])).toBe('top\nmine\nyours\n');
    // The missing line break belongs to a line that’s gone, not to the one above.
    const empty = 'top\n<<<<<<< a\n=======\nyours\n>>>>>>> b\n';
    expect(settle(empty, read(empty, { ours: true }), ['ours'])).toBe('top\n');
  });
});

describe('showing places', () => {
  it('has a few lines around each place, and never the same one twice', () => {
    const mark = (name: string) => `<<<<<<< a\n${name}\n=======\n>>>>>>> b\n`;
    const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}\n`).join('');
    const text = numbers(1, 5) + mark('A') + numbers(6, 9) + mark('B') + numbers(10, 20) + mark('ü');
    const bytes = Buffer.from(text, 'utf8').toString('latin1');
    const file = toConflictFile({ ok: true, conflict: read(bytes) });
    if (file.status !== 'places') throw new Error('No places');
    expect(file.places.map(({ before, ours, after }) => [before, ours, after])).toEqual([
      [['3', '4', '5'], ['A'], ['6', '7', '8']],
      [['9'], ['B'], ['10', '11', '12']],
      [['18', '19', '20'], ['ü'], []],
    ]);
    expect(file.places.map((place) => place.line)).toEqual([6, 14, 29]);
  });

  it('passes on why there’s nothing to choose', () => {
    expect(toConflictFile({ ok: false, status: 'none' })).toEqual({ status: 'none' });
    expect(toConflictFile({ ok: false, status: 'unmarked' })).toEqual({ status: 'unmarked' });
    expect(toConflictFile({ ok: false, status: 'unsupported', reason: 'No.' })).toEqual({ status: 'unsupported', reason: 'No.' });
  });
});
