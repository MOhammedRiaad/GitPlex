import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const { contributes, icon, engines, devDependencies } = JSON.parse(read('package.json')) as {
  icon: string;
  engines: { vscode: string };
  devDependencies: Record<string, string>;
  contributes: {
    commands: { command: string; title: string }[];
    menus: Record<string, { command: string }[]>;
    configuration: { properties: Record<string, unknown> };
    viewsContainers: { activitybar: { icon: string }[] };
    walkthroughs: { steps: { id: string; description: string; media: { svg: string; altText: string }; completionEvents?: string[] }[] }[];
  };
};
const commands = new Set(contributes.commands.map(({ command }) => command));
const steps = contributes.walkthroughs.flatMap((walkthrough) => walkthrough.steps);
/** VS Code makes this one for every view. */
const known = (command: string) => commands.has(command) || command === 'gitUi.sidebar.focus';

describe('the manifest', () => {
  it('only has menu entries for commands that exist', () => {
    for (const { command } of Object.values(contributes.menus).flat()) expect(commands).toContain(command);
  });

  it('packages every file it names', () => {
    const packaged = read('.vscodeignore').split('\n').filter((line) => line.startsWith('!'));
    const files = [icon, ...contributes.viewsContainers.activitybar.map((bar) => bar.icon), ...steps.map(({ media }) => media.svg)];
    for (const file of files) {
      expect(read(file).length).toBeGreaterThan(0);
      expect(packaged.some((line) => line.slice(1) === file || line.slice(1) === file.replace(/[^/]+(?=\.svg$)/, '*')), file).toBe(true);
    }
  });

  it('is built against the oldest VS Code it says it works with', () => {
    expect(devDependencies['@types/vscode']!.slice(1)).toBe(engines.vscode.slice(1));
  });

  it('has no links to local files in its texts, which packaging refuses without a public address', () => {
    for (const file of ['README.md', 'CHANGELOG.md']) {
      for (const [, target] of read(file).matchAll(/\]\(([^)]+)\)/g)) expect(target).toMatch(/^(https:|#)/);
    }
  });

  it('explains every setting in the README', () => {
    for (const name of Object.keys(contributes.configuration.properties)) expect(read('README.md')).toContain(name);
  });
});

describe('the getting started guide', () => {
  it.each(steps)('$id leads to commands, settings and views that exist', ({ description, media, completionEvents = [] }) => {
    for (const [, command] of description.matchAll(/\(command:([^)]+)\)/g)) expect(known(command!), command).toBe(true);
    for (const event of completionEvents) {
      const [kind, name] = event.split(':') as [string, string];
      if (kind === 'onCommand') expect(commands).toContain(name);
      else if (kind === 'onSettingChanged') expect(contributes.configuration.properties).toHaveProperty([name]);
      else expect(event).toBe('onView:gitUi.sidebar');
    }
    expect(media.altText).not.toBe('');
  });

  it.each(steps)('has a drawing for $id that follows the color theme', ({ media }) => {
    const drawing = read(media.svg);
    expect(drawing).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox=/);
    // Colors only stand after a comma, as a fallback for a theme color.
    expect(drawing).not.toMatch(/(?:fill|stroke)="#/);
    expect(drawing).not.toMatch(/<script|<image|href=/);
  });
});
