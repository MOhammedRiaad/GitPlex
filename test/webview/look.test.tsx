import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FileChangeKind, HeadState } from '../../src/shared/types';
import { Avatar } from '../../webview/src/components/Avatar';
import { FILE_GLYPHS, GIT_ICONS, type GitIconName } from '../../webview/src/components/gitIcons';
import { FileBadge, Icon, IconButton } from '../../webview/src/components/Icon';
import { SyncTrack } from '../../webview/src/components/SyncTrack';
import { KIND_LABEL } from '../../webview/src/lib/format';
import { initials, laneColor, personColor } from '../../webview/src/lib/lanes';
import { repoState } from '../helpers/state';

const webview = join(import.meta.dirname, '../../webview/src');
const sources = readdirSync(webview, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.tsx?$/.test(path))
  .map((path) => readFileSync(join(webview, path), 'utf8'))
  .join('\n');

describe('icons', () => {
  // A wrong name shows nothing at all, and no type or runtime error says so.
  it('exist in VS Code’s icon font', () => {
    const font = readFileSync(join(import.meta.dirname, '../../node_modules/@vscode/codicons/dist/codicon.css'), 'utf8');
    const names = [...sources.matchAll(/['"]code:([a-z0-9-]+)['"]|\bcodicon-([a-z0-9-]+)/g)].map((match) => match[1] ?? match[2]!);
    // The dialog messages build theirs from the tone.
    names.push('error', 'warning');
    expect(names.length).toBeGreaterThan(15);
    expect(names.filter((name) => !font.includes(`.codicon-${name}:before`))).toEqual([]);
  });

  it('are hidden from screen readers, because the control around them has the name', () => {
    const { container } = render(
      <>
        {(Object.keys(GIT_ICONS) as GitIconName[]).map((name) => (
          <Icon key={name} name={name} />
        ))}
        {(Object.keys(FILE_GLYPHS) as FileChangeKind[]).map((kind) => (
          <FileBadge key={kind} kind={kind} />
        ))}
        <Icon name="code:trash" />
      </>,
    );
    expect(container.children).toHaveLength(Object.keys(GIT_ICONS).length + Object.keys(FILE_GLYPHS).length + 1);
    for (const icon of container.children) expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('have a drawing for every kind of file change', () => {
    expect(Object.keys(FILE_GLYPHS).sort()).toEqual(Object.keys(KIND_LABEL).sort());
  });

  it('look different for actions that are easy to confuse', () => {
    const drawing = (name: GitIconName) => render(<Icon name={name} />).container.innerHTML;
    const all = (Object.keys(GIT_ICONS) as GitIconName[]).map(drawing);
    expect(new Set(all).size).toBe(all.length);
  });

  it('name the button they are in', () => {
    render(<IconButton icon="merge" label="Merge search" onClick={() => {}} />);
    expect(screen.getByRole('button', { name: 'Merge search' })).toHaveAttribute('title', 'Merge search');
  });
});

describe('people', () => {
  it.each([
    ['Ada Lovelace', 'AL'],
    ['Grace Brewster Hopper', 'GH'],
    ['ada', 'A'],
    ['  linus   torvalds ', 'LT'],
    ['李 小龙', '李小'],
    ['🦊 Fox', '🦊F'],
    ['', '?'],
    ['   ', '?'],
  ])('shortens %j to %s', (name, expected) => {
    expect(initials(name)).toBe(expected);
  });

  it('always shortens to something, whatever the name', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (name) => {
        expect(initials(name).length).toBeGreaterThan(0);
      }),
    );
  });

  it('keep one color, however their address is written', async () => {
    const palette = new Set([0, 1, 2, 3, 4, 5].map(laneColor));
    expect(palette.size).toBe(6);
    await fc.assert(
      fc.property(fc.emailAddress(), (email) => {
        expect(palette).toContain(personColor(email));
        expect(personColor(` ${email.toUpperCase()} `)).toBe(personColor(email));
      }),
    );
    // Not everyone gets the same one.
    expect(new Set(['a@x.io', 'b@x.io', 'c@x.io', 'd@x.io'].map(personColor)).size).toBeGreaterThan(1);
  });

  it('are not read out twice', () => {
    const { container } = render(<Avatar name="Ada Lovelace" email="ada@example.com" />);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(container).toHaveTextContent('AL');
  });
});

describe('the line between you and the remote', () => {
  const show = (head: Partial<HeadState>, hasRemote = true) => {
    const { container } = render(<SyncTrack head={{ ...repoState().head, ...head }} hasRemote={hasRemote} />);
    return { container, line: container.querySelector('.sync-line') };
  };
  const linked = { branch: 'main', upstream: 'origin/main', upstreamGone: false, ahead: 0, behind: 0 };

  it('shows what waits in each direction', () => {
    const { container } = show({ ...linked, ahead: 2, behind: 3 });
    expect(container.querySelector('.outgoing')).toHaveTextContent('2');
    expect(container.querySelector('.incoming')).toHaveTextContent('3');
    expect(container.querySelector('.codicon-check')).toBeNull();
  });

  it('shows a check mark when both sides are the same', () => {
    const { container } = show(linked);
    expect(container.querySelector('.codicon-check')).not.toBeNull();
    expect(container.querySelector('.sync-count')).toBeNull();
  });

  it.each([
    ['was never published', { ...linked, upstream: null }],
    ['was deleted on the remote', { ...linked, upstreamGone: true, ahead: 4 }],
  ])('is broken when the branch %s', (_, head) => {
    const { line } = show(head);
    expect(line).toHaveClass('unlinked');
    expect(line).toBeEmptyDOMElement();
  });

  it('is left out without a remote', () => {
    expect(show(linked, false).line).toBeNull();
  });

  it('says where you are, with or without a branch', () => {
    show(linked);
    expect(screen.getByText('main').parentElement).toHaveTextContent('Current branch: main');
    show({ ...linked, branch: null, oid: 'abcdef0123456789' });
    expect(screen.getByText('Commit abcdef0').parentElement).toHaveTextContent('Not on a branch: Commit abcdef0');
    const { container } = show({ ...linked, branch: null, oid: null });
    expect(within(container).getByText('No branch')).toBeInTheDocument();
  });
});
