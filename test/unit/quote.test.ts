import { describe, expect, it } from 'vitest';
import { formatCommand, quoteArgument } from '../../src/shared/quote';

describe('formatCommand', () => {
  it('leaves simple arguments alone', () => {
    expect(formatCommand(['switch', '--create', 'feature/login'])).toBe('git switch --create feature/login');
  });

  it.each([
    ['', "''"],
    ['two words', "'two words'"],
    ["it's", "'it'\\''s'"],
    ['$HOME', "'$HOME'"],
    ['a;b', "'a;b'"],
    ['`x`', "'`x`'"],
    ['line\nbreak', "'line\nbreak'"],
    ['HEAD~1', "'HEAD~1'"],
    ['*.ts', "'*.ts'"],
  ])('quotes %j', (argument, expected) => {
    expect(quoteArgument(argument)).toBe(expected);
  });
});
