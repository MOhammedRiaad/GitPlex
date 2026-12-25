import { describe, expect, it } from 'vitest';
import { formatCommand, hidePassword, quoteArgument } from '../../src/shared/quote';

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

describe('hidePassword', () => {
  it.each([
    ['https://ada:secret@example.com/a.git', 'https://ada:•••@example.com/a.git'],
    ['https://ada:p@ssword@example.com/a.git', 'https://ada:•••@example.com/a.git'],
    ['https://ghp_abc123XYZ@github.com/org/repo.git', 'https://•••@github.com/org/repo.git'],
    ['https://glpat-abc_123@gitlab.com/org/repo.git', 'https://•••@gitlab.com/org/repo.git'],
    ['https://0123456789abcdef0123456789abcdef01234567@example.com/a.git', 'https://•••@example.com/a.git'],
    ['https://a-very-long-organization-name-here@example.com', 'https://a-very-long-organization-name-here@example.com'],
    ['https://ada.lovelace%40example.com@example.com', 'https://ada.lovelace%40example.com@example.com'],
    ['https://:token@example.com', 'https://:•••@example.com'],
    ['git push https://a:b@x.y main', 'git push https://a:•••@x.y main'],
    ['https://ada@example.com/a.git', 'https://ada@example.com/a.git'],
    ['https://example.com:8080/a@b', 'https://example.com:8080/a@b'],
    ['git@github.com:ada/a.git', 'git@github.com:ada/a.git'],
    ['ssh://git@example.com:22/a.git', 'ssh://git@example.com:22/a.git'],
    ['C:/work/a:b@c', 'C:/work/a:b@c'],
  ])('turns %s into %s', (address, expected) => {
    expect(hidePassword(address)).toBe(expected);
  });
});
