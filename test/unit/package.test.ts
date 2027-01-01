import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MINIMUM_GIT_VERSION } from '../../src/core/git/repository';
import { MENU_ACTIONS } from '../../src/shared/menu';

const root = join(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
const sources = (folder: string): [string, string][] =>
  readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => `${folder}/${file.replaceAll('\\', '/')}`)
    .map((path) => [path, read(path)]);

interface Manifest {
  icon: string;
  main: string;
  activationEvents: string[];
  engines: { vscode: string };
  scripts: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies: Record<string, string>;
  contributes: {
    commands: { command: string; title: string }[];
    menus: Record<string, { command: string; when?: string }[]>;
    configuration: { properties: Record<string, { default: unknown; scope?: string }> };
    views: Record<string, { id: string; when?: string }[]>;
    viewsContainers: { activitybar: { id: string; icon: string }[] };
    walkthroughs: { steps: { id: string; description: string; media: { svg: string; altText: string }; completionEvents?: string[]; when?: string }[] }[];
  };
}
const manifest = JSON.parse(read('package.json')) as Manifest;
const { contributes, icon, engines, devDependencies } = manifest;
const commands = new Set(contributes.commands.map(({ command }) => command));
const steps = contributes.walkthroughs.flatMap((walkthrough) => walkthrough.steps);
const views = Object.values(contributes.views).flat().map(({ id }) => id);
/** VS Code makes this one for every view. */
const known = (command: string) => commands.has(command) || views.some((view) => command === `${view}.focus`);

/** Commands that were registered but not contributed are for the views, which run them with a target. */
function commandProblems(contributed: ReadonlySet<string>, extension: string, editor: string): string[] {
  const registered = new Set([...extension.matchAll(/command\('(\w+)'/g)].map((match) => `gitplex.${match[1]}`));
  // Those of the menus are registered in a loop over their list, which only counts when the loop is there.
  if (/for \(const (\w+) of MENU_ACTIONS\)[^\n]*\bcommand\(`menu\.\$\{\1\}`/.test(extension)) {
    for (const action of MENU_ACTIONS) registered.add(`gitplex.menu.${action}`);
  }
  const internal = new Set([...editor.matchAll(/executeCommand\('(gitplex\.\w+)', target\)/g)].map((match) => match[1]!));
  return [
    ...[...contributed].filter((command) => !registered.has(command)).map((command) => `${command} isn’t registered`),
    ...[...registered].filter((command) => !contributed.has(command) && !internal.has(command)).map((command) => `${command} isn’t contributed`),
  ];
}

/** Menus, links of the guide and `when` clauses that name something that isn’t there. */
function referenceProblems(found: Manifest['contributes']): string[] {
  const entries = Object.values(found.menus).flat();
  const all = found.walkthroughs.flatMap((walkthrough) => walkthrough.steps);
  const named = [
    ...entries.map(({ command }) => command),
    ...all.flatMap(({ description }) => [...description.matchAll(/\(command:([^)?]+)/g)].map((match) => match[1]!)),
    ...all.flatMap(({ completionEvents = [] }) => completionEvents.filter((event) => event.startsWith('onCommand:')).map((event) => event.slice(10))),
  ];
  const whens = [...entries, ...all].flatMap(({ when }) => when ?? []);
  return [
    ...named.filter((command) => !known(command)),
    ...whens.flatMap((when) => [...when.matchAll(/\bview == ([\w.]+)/g)].map((match) => match[1]!).filter((view) => !views.includes(view))),
  ];
}

/** Settings that the code doesn’t read, or that the README doesn’t list with their default. */
function settingProblems(properties: Manifest['contributes']['configuration']['properties'], code: string, readme: string): string[] {
  return Object.entries(properties).flatMap(([name, { default: value }]) => {
    const short = name.replace(/^gitplex\./, '');
    const shown = typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value);
    return [
      ...(new RegExp(`config\\.get(<[^()]*>)?\\('${short}'`).test(code) ? [] : [`${name} isn’t read`]),
      ...(readme.includes(`| \`${name}\` | \`${shown}\` |`) ? [] : [`${name} isn’t in the table with ${shown}`]),
    ];
  });
}

/** Whether the lines of .vscodeignore let a file into the package. */
function packaged(ignore: string, file: string): boolean {
  return ignore
    .split('\n')
    .filter((line) => line.startsWith('!'))
    .some((line) => new RegExp(`^${line.slice(1).trim().replaceAll('.', '\\.').replaceAll('*', '[^/]*')}$`).test(file));
}

const versionInReadme = (readme: string) => /You need Git (\d+\.\d+) or newer\./.exec(readme)?.[1];

function installProblems(found: Pick<Manifest, 'dependencies' | 'optionalDependencies' | 'scripts'>): string[] {
  return [
    ...Object.keys({ ...found.dependencies, ...found.optionalDependencies }),
    ...Object.keys(found.scripts).filter((name) => /^(pre|post)?(install|uninstall)$|^prepare$/.test(name)),
  ];
}

/** Files that do what only one place may do, or nobody. */
function codeProblems(files: [string, string][]): string[] {
  const rules: [RegExp, (path: string) => boolean, string][] = [
    [/\b(?:dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML)\b/, () => true, 'writes HTML'],
    [/from 'vscode'|require\('vscode'\)|import\('vscode'\)/, (path) => /^src\/(core|shared|host)\//.test(path), 'imports vscode'],
    [/['"](?:node:)?child_process['"]/, (path) => path !== 'src/core/git/runner.ts', 'starts programs'],
  ];
  return files.flatMap(([path, text]) => rules.filter(([pattern, applies]) => applies(path) && pattern.test(text)).map(([, , what]) => `${path} ${what}`));
}

function policyProblems(views: string): string[] {
  const policy = /const policy = \[([\s\S]*?)\]\.join/.exec(views)?.[1] ?? '';
  const directives = policy.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('"') || line.startsWith('`'));
  const scripts = directives.filter((line) => /^.(script-src|default-src)/.test(line)).join(' ');
  return [
    ...(directives.some((line) => line.startsWith(`"default-src 'none'"`)) ? [] : ['no default-src none']),
    ...(/unsafe-inline|unsafe-eval/.test(scripts) ? ['unsafe scripts'] : []),
    ...(/unsafe-eval/.test(policy) ? ['unsafe-eval'] : []),
    ...(/Content-Security-Policy/.test(views) ? [] : ['the page doesn’t use the policy']),
  ];
}

const extension = read('src/vscode/extension.ts');
const editor = read('src/vscode/editor.ts');
const readme = read('README.md');
const code = [...sources('src'), ...sources('webview/src')];

describe('the manifest', () => {
  it('registers exactly the commands it contributes, besides those for the views', () => {
    expect(commandProblems(commands, extension, editor)).toEqual([]);
    expect(commandProblems(new Set([...commands, 'gitplex.nothing']), extension, editor)).toEqual(['gitplex.nothing isn’t registered']);
    expect(commandProblems(commands, `${extension}\ncommand('forgotten', () => 1)`, editor)).toEqual(['gitplex.forgotten isn’t contributed']);
    const missing = MENU_ACTIONS.map((action) => `gitplex.menu.${action} isn’t registered`);
    expect(commandProblems(commands, extension.replace('of MENU_ACTIONS', 'of []'), editor)).toEqual(missing);
    const fewer = new Set([...commands].filter((command) => command !== 'gitplex.menu.commit.revert'));
    expect(commandProblems(fewer, extension, editor)).toEqual(['gitplex.menu.commit.revert isn’t contributed']);
  });

  it('only names commands and views that exist in menus, the guide and when clauses', () => {
    expect(referenceProblems(contributes)).toEqual([]);
    const broken = JSON.parse(JSON.stringify(contributes).replace('command:gitplex.openGraph', 'command:gitplex.openGraf').replace('view == gitplex.sidebar', 'view == gitplex.side')) as Manifest['contributes'];
    expect(referenceProblems(broken).sort()).toEqual(['gitplex.openGraf', 'gitplex.side']);
  });

  it('has settings that the code reads and the README lists with their default', () => {
    const settings = contributes.configuration.properties;
    expect(settingProblems(settings, editor, readme)).toEqual([]);
    expect(settingProblems(settings, editor.replace("('preview'", "('peek'"), readme)).toEqual(['gitplex.preview isn’t read']);
    expect(settingProblems(settings, editor, readme.replace('| `10` |', '| `100` |'))).toEqual(['gitplex.restorePoints.maxFileSizeMB isn’t in the table with 10']);
  });

  it('lets no project change what is previewed or saved', () => {
    const own = Object.entries(contributes.configuration.properties).filter(([, { scope }]) => scope === 'application');
    expect(own.map(([name]) => name)).toEqual(['gitplex.mode', 'gitplex.preview', 'gitplex.restorePoints.maxFileSizeMB']);
  });

  it('has a view that never shows, which only carries the number on the icon', () => {
    // After the sidebar, which has to stay the view that opens.
    expect(contributes.views['gitplex']!.map(({ id, when }) => [id, when])).toEqual([['gitplex.sidebar', undefined], ['gitplex.count', 'gitplex.never']]);
    expect(manifest.activationEvents).toContain('onStartupFinished');
    // A second number on another view would be added to it.
    expect(code.filter(([, text]) => /\.badge\b/.test(text)).map(([path]) => path)).toEqual(['src/vscode/counter.ts']);
  });

  it('packages every file it names', () => {
    const ignore = read('.vscodeignore');
    const files = [icon, ...contributes.viewsContainers.activitybar.map((bar) => bar.icon), ...steps.map(({ media }) => media.svg)];
    for (const file of files) {
      expect(read(file).length).toBeGreaterThan(0);
      expect(packaged(ignore, file), file).toBe(true);
    }
    // The bundle is built, so only its place can be checked.
    expect(packaged(ignore, manifest.main.replace('./', ''))).toBe(true);
    expect(packaged(ignore, 'media/guide/open.png')).toBe(false);
    expect(packaged(ignore, 'CONTRIBUTING.md')).toBe(false);
    expect(packaged(ignore, 'SECURITY.md')).toBe(false);
  });

  it('asks for the Git that the README says', () => {
    expect(versionInReadme(readme)).toBe(MINIMUM_GIT_VERSION.join('.'));
    expect(versionInReadme(readme.replace('You need Git 2.25', 'You need Git 2.20'))).not.toBe(MINIMUM_GIT_VERSION.join('.'));
  });

  it('has everything bundled, and runs nothing when it’s installed', () => {
    expect(installProblems(manifest)).toEqual([]);
    expect(installProblems({ dependencies: { zod: '1' }, scripts: { postinstall: 'x', build: 'y' } })).toEqual(['zod', 'postinstall']);
  });

  it('is built against the oldest VS Code it says it works with', () => {
    expect(devDependencies['@types/vscode']!.slice(1)).toBe(engines.vscode.slice(1));
  });

  it('links to no local files in its texts, except the pictures, which the Marketplace gets from the repository', () => {
    for (const file of ['README.md', 'CHANGELOG.md']) {
      for (const [, picture, alt, target] of read(file).matchAll(/(!?)\[([^\]]*)\]\(([^)]+)\)/g)) {
        if (!picture) expect(target).toMatch(/^(https:|#)/);
        else {
          expect(target).toMatch(/^media\/screenshots\/[\w-]+\.png$/);
          expect(existsSync(join(root, target!)), target).toBe(true);
          expect(alt!.length, target).toBeGreaterThan(20);
        }
      }
    }
  });

  it('gets released from the repository it names, by the workflow that the Marketplace trusts', () => {
    const { repository } = manifest as unknown as { repository: { url: string } };
    // With another address, preparing a release would push to GitHub instead of to its copy.
    expect(/repositoryUrl: '(.+)'/.exec(read('release.config.mjs'))?.[1]).toBe(repository.url);
    expect(/^address='(.+)'$/m.exec(read('release/prepare.sh'))?.[1]).toBe(repository.url);
    const [prepare, publish] = read('.github/workflows/publish.yml').split('\n  publish:\n');
    expect(prepare).not.toMatch(/: write/);
    expect(publish).toMatch(/^ {4}environment: marketplace$/m);
  });
});

describe('the sources', () => {
  it('write no HTML, keep vscode out of the core, and start programs in one place', () => {
    expect(code.length).toBeGreaterThan(100);
    expect(codeProblems(code)).toEqual([]);
    expect(
      codeProblems([
        ['webview/src/a.tsx', '<p dangerouslySetInnerHTML={x} />'],
        ['src/core/b.ts', "import * as vscode from 'vscode';"],
        ['src/vscode/c.ts', "import { exec } from 'node:child_process';"],
        ['src/core/git/runner.ts', "import { spawn } from 'node:child_process';"],
      ]),
    ).toEqual(['webview/src/a.tsx writes HTML', 'src/core/b.ts imports vscode', 'src/vscode/c.ts starts programs']);
  });

  it('give the page a policy that allows nothing but its own script', () => {
    const views = read('src/vscode/views.ts');
    expect(policyProblems(views)).toEqual([]);
    expect(policyProblems(views.replace("default-src 'none'", "default-src 'self'"))).toEqual(['no default-src none']);
    expect(policyProblems(views.replace("script-src 'nonce-${nonce}'", "script-src 'unsafe-inline'"))).toEqual(['unsafe scripts']);
  });
});

describe('the getting started guide', () => {
  it.each(steps)('$id leads to commands, settings and views that exist', ({ description, media, completionEvents = [] }) => {
    for (const [, command] of description.matchAll(/\(command:([^)]+)\)/g)) expect(known(command!), command).toBe(true);
    for (const event of completionEvents) {
      const [kind, name] = event.split(':') as [string, string];
      if (kind === 'onCommand') expect(commands).toContain(name);
      else if (kind === 'onSettingChanged') expect(contributes.configuration.properties).toHaveProperty([name]);
      else expect(event).toBe('onView:gitplex.sidebar');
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
