import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { withCoAuthors } from '../../src/shared/people';

const ada = { name: 'Ada', email: 'ada@example.com' };
const bob = { name: ' Bob ', email: ' Bob@x.org ' };
const line = 'Co-authored-by: Ada <ada@example.com>';

describe('co-authors in a commit message', () => {
  it.each([
    ['one line', 'Fix', `Fix\n\n${line}`],
    ['line breaks at the end', 'Fix\n\nMore\n\n', `Fix\n\nMore\n\n${line}`],
    ['lines of the same kind', 'Fix\n\nFixes: #1\nSigned-off-by: Me <m@x>', `Fix\n\nFixes: #1\nSigned-off-by: Me <m@x>\n${line}`],
    ['a last part that only looks a bit like it', 'Fix\n\nNote: this\nis text', `Fix\n\nNote: this\nis text\n\n${line}`],
    ['a first line that looks like it', 'fix: the login', `fix: the login\n\n${line}`],
    ['someone who’s already there', `Fix\n\nco-authored-by: A. L. <ADA@example.com>`, `Fix\n\nco-authored-by: A. L. <ADA@example.com>`],
  ])('go after %s', (_, message, result) => {
    expect(withCoAuthors(message, [ada])).toBe(result);
  });

  it('are named once, without spaces around them', () => {
    expect(withCoAuthors('Fix', [ada, bob, { ...ada, name: 'Ada L.' }])).toBe(`Fix\n\n${line}\nCo-authored-by: Bob <Bob@x.org>`);
    expect(withCoAuthors('Fix \n', [])).toBe('Fix \n');
  });

  it('never change the message, and adding them twice is the same as once', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('a', '', 'Key: value', line, 'Co-authored-by: x', ' b'), { minLength: 1, maxLength: 7 }), (lines) => {
        const message = `Subject\n${lines.join('\n')}`;
        const once = withCoAuthors(message, [ada, bob]);
        expect(once.startsWith(message.trimEnd())).toBe(true);
        expect(withCoAuthors(once, [bob, ada])).toBe(once);
      }),
    );
  });
});
