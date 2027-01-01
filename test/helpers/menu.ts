/**
 * Does what VS Code does with the menus of a webview, as read from its code (versions 1.96.0 and 1.151.1):
 * it asks the `when` clause of every entry in `webview/context`. What the clauses see is put together by
 * `contextOf` in `test/webview/vscodeContext.ts`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Entry {
  command: string;
  when: string;
  group: string;
}

export const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as {
  contributes: {
    commands: { command: string; title: string; category?: string }[];
    menus: { commandPalette: { command: string; when: string }[]; 'webview/context': Entry[] };
  };
};

export type Context = Record<string, unknown>;

/** The few things the clauses here use: `!`, `&&`, `||`, `==` and brackets. */
export function matches(when: string, context: Context): boolean {
  const tokens = when.match(/&&|\|\||==|!|\(|\)|'[^']*'|[\w.]+/g)!;
  if (tokens.join('') !== when.replaceAll(/ (?=([^']*'[^']*')*[^']*$)/g, '')) throw new Error(`Can’t read ${when}`);
  let at = 0;
  const either = (): boolean => {
    let value = both();
    while (tokens[at] === '||') {
      at++;
      value = both() || value;
    }
    return value;
  };
  const both = (): boolean => {
    let value = one();
    while (tokens[at] === '&&') {
      at++;
      value = one() && value;
    }
    return value;
  };
  const one = (): boolean => {
    const token = tokens[at++]!;
    if (token === '!') return !one();
    if (token === '(') {
      const value = either();
      at++;
      return value;
    }
    if (tokens[at] !== '==') return Boolean(context[token]);
    at++;
    return context[token] === tokens[at++]!.slice(1, -1);
  };
  return either();
}

const order = ({ group }: Entry) => {
  const [name, position] = group.split('@') as [string, string];
  return [name, Number(position)] as const;
};

/** The actions that the menu would list, in its order. */
export function menuFor(context: Context, webviewId: string): string[] {
  return manifest.contributes.menus['webview/context']
    .filter((entry) => matches(entry.when, { ...context, webviewId }))
    .sort((a, b) => {
      const [[first, one], [second, two]] = [order(a), order(b)];
      return first.localeCompare(second) || one - two;
    })
    .map((entry) => entry.command.replace('gitplex.menu.', ''));
}
