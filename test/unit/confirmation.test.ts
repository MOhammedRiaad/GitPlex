import { describe, expect, it } from 'vitest';
import { needsConfirmation } from '../../src/core/operations/service';

describe('needsConfirmation', () => {
  it.each([
    ['routine', 'beginner', 'always', false],
    ['safe', 'beginner', 'auto', true],
    ['safe', 'expert', 'auto', false],
    ['safe', 'expert', 'always', true],
    ['safe', 'beginner', 'risky', false],
    ['caution', 'expert', 'risky', true],
    ['danger', 'expert', 'risky', true],
  ] as const)('%s, %s mode, preview %s: %s', (risk, mode, preview, expected) => {
    expect(needsConfirmation(risk, mode, preview)).toBe(expected);
  });
});
