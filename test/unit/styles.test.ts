import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(join(import.meta.dirname, '../../webview/src/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** What stands inside every block that starts with `start`, braces included. */
function blocks(css: string, start: string): string {
  let found = '';
  for (let at = css.indexOf(start); at !== -1; at = css.indexOf(start, at + 1)) {
    let depth = 0;
    let end = css.indexOf('{', at);
    do depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0;
    while (++end < css.length && depth > 0);
    found += css.slice(at, end);
  }
  return found;
}

/** Every animation and transition that runs also for people who asked for less movement. */
function moving(css: string): string[] {
  let still = css;
  for (const part of blocks(css, '@media (prefers-reduced-motion: no-preference)').split('@media').filter(Boolean)) {
    still = still.replace(`@media${part}`, '');
  }
  return still.match(/(?<![-\w])(?:animation|transition)(?:-[a-z]+)?:[^;}]*/g) ?? [];
}

describe('the style sheet', () => {
  it('only moves things for people who didn’t ask for less movement', () => {
    expect(styles).toContain('animation:');
    expect(moving(styles)).toEqual([]);
    expect(moving(`${styles}\n.row { transition: opacity 1s; }`)).toEqual(['transition: opacity 1s']);
  });

  it.each(['.blame-block.related', '.blame-block.selected', '.commit-row[aria-selected=', '.action-option[aria-selected=', '.mode-switch [aria-pressed=', '.row[aria-current]', '.activity-bar'])(
    'keeps what a tint says about %s visible without backgrounds',
    (selector) => {
      expect(blocks(styles, '@media (forced-colors: active)')).toContain(selector);
    },
  );
});
