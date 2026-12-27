import { describe, expect, it } from 'vitest';
import { coAuthors, type LoggedCommit, logReader, perWeek } from '../../src/core/git/activity';

const output = Buffer.from(
  '\x011700000000\0Ada Ünï\0ada@example.com\0Co-authored-by: Bo <bo@example.com>\n\0\nmy file.txt\0-dash\0\x011700000001\0Bo\0bo@example.com\0\0',
);
const expected: LoggedCommit[] = [
  { time: 1700000000, name: 'Ada Ünï', email: 'ada@example.com', trailers: 'Co-authored-by: Bo <bo@example.com>\n', files: ['my file.txt', '-dash'] },
  { time: 1700000001, name: 'Bo', email: 'bo@example.com', trailers: '', files: [] },
];

describe('reading the log as it arrives', () => {
  it.each([1, 2, 7, 1000])('puts commits together from pieces of %d bytes', (size) => {
    const found: LoggedCommit[] = [];
    const reader = logReader((commit) => found.push(commit));
    for (let at = 0; at < output.length; at += size) reader.push(output.subarray(at, at + size));
    reader.end();
    expect(found).toEqual(expected);
  });

  it('finds nothing in no output', () => {
    const found: LoggedCommit[] = [];
    logReader((commit) => found.push(commit)).end();
    expect(found).toEqual([]);
  });
});

describe('co-authors', () => {
  it('are read from their lines, whatever the case', () => {
    expect(coAuthors('Signed-off-by: X <x@example.com>\nco-AUTHORED-by:  Ada L <ada@example.com> \nCo-authored-by: <b@example.com>\nCo-authored-by: nobody\n')).toEqual([
      'Ada L <ada@example.com>',
      ' <b@example.com>',
    ]);
  });
});

describe('commits per week', () => {
  const at = (month: number, date: number) => new Date(2025, month - 1, date, 12).getTime();
  const monday = (month: number, date: number) => new Date(2025, month - 1, date).getTime() / 1000;

  it('starts weeks on Monday and keeps the empty ones', () => {
    // 2 March 2025 is a Sunday.
    expect(perWeek([at(3, 2), at(3, 17), at(3, 18)], null, at(3, 19))).toEqual({
      weeksPerBar: 1,
      weeks: [
        { start: monday(2, 24), commits: 1 },
        { start: monday(3, 3), commits: 0 },
        { start: monday(3, 10), commits: 0 },
        { start: monday(3, 17), commits: 2 },
      ],
    });
  });

  it('covers the whole period, also across a clock change', () => {
    const { weeks } = perWeek([at(4, 14)], at(3, 24), at(4, 15));
    expect(weeks.map((week) => week.commits)).toEqual([0, 0, 0, 1]);
  });

  it('puts several weeks into a bar over many years', () => {
    const { weeks, weeksPerBar } = perWeek([new Date(2015, 0, 1).getTime(), at(1, 1)], null, at(1, 2));
    expect(weeksPerBar).toBeGreaterThan(1);
    expect(weeks.length).toBeLessThanOrEqual(104);
    expect(weeks.reduce((sum, week) => sum + week.commits, 0)).toBe(2);
  });

  it('is empty without commits', () => {
    expect(perWeek([], at(1, 1), at(2, 1))).toEqual({ weeks: [], weeksPerBar: 1 });
  });
});
