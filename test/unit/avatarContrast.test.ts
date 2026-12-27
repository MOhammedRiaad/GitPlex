import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { laneColor } from '../../webview/src/lib/lanes';

const styles = readFileSync(join(import.meta.dirname, '../../webview/src/styles.css'), 'utf8');
const rule = /\n\.avatar \{([^}]+)\}/.exec(styles)![1]!;
const tint = Number(/background: color-mix\(in srgb, var\(--tone\) (\d+)%, transparent\)/.exec(rule)![1]) / 100;

/** The colors of VS Code’s own dark and light themes. Initials stand on the editor, the side bar and rows. */
const THEMES = {
  dark: {
    foreground: '#cccccc',
    surfaces: ['#1f1f1f', '#181818', '#2a2d2e', '#04395e'],
    charts: { blue: '#3794ff', orange: '#d18616', green: '#89d185', purple: '#b180d7', red: '#f14c4c', yellow: '#cca700' },
  },
  light: {
    foreground: '#3b3b3b',
    surfaces: ['#ffffff', '#f8f8f8', '#f2f2f2', '#e8e8e8'],
    charts: { blue: '#1a85ff', orange: '#d18616', green: '#388a34', purple: '#652d90', red: '#e51400', yellow: '#bf8803' },
  },
};

const channels = (color: string) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
function luminance(color: number[]) {
  const [r, g, b] = color.map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: number[], b: number[]) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

function expectReadable(theme: (typeof THEMES)['dark'], share: number) {
  for (let index = 0; index < 6; index++) {
    const name = /charts-(\w+)/.exec(laneColor(index))![1] as keyof typeof theme.charts;
    for (const surface of theme.surfaces) {
      const tone = channels(theme.charts[name]);
      const background = channels(surface).map((value, at) => tone[at]! * share + value * (1 - share));
      expect(contrast(channels(theme.foreground), background), `${name} ${share} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  }
}

describe('the initials of a person', () => {
  it('are in the color of text', () => {
    expect(rule).toContain('color: var(--vscode-foreground);');
  });

  it.each(Object.entries(THEMES))('can be read on every color in the %s theme', (_, theme) => {
    expectReadable(theme, tint);
  });
});

describe('the name of a branch or tag', () => {
  const tints = [...styles.matchAll(/\n\.ref[\w-]* \{[^}]*?background: color-mix\(in srgb, var\(--tone\) (\d+)%/g)].map((match) => Number(match[1]) / 100);

  it.each(Object.entries(THEMES))('can be read on every lane color in the %s theme', (_, theme) => {
    expect(tints).toHaveLength(2);
    for (const share of tints) expectReadable(theme, share);
  });
});
