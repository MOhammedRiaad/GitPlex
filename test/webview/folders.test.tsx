import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { folderState, folderTree, isFixed, sameFolders, toggleFolder } from '../../webview/src/lib/folders';

const available = ['app', 'app/api', 'app/web', 'docs', 'media', 'media/img', 'media/raw', 'media/video'];
const tree = folderTree(available, []);

describe('choosing folders', () => {
  it('lists two levels, and deeper ones that someone chose', () => {
    expect(tree).toEqual([
      { path: 'app', children: ['app/api', 'app/web'] },
      { path: 'docs', children: [] },
      { path: 'media', children: ['media/img', 'media/raw', 'media/video'] },
    ]);
    expect(folderTree(['app'], ['app/web/src'])).toEqual([{ path: 'app', children: ['app/web/src'] }]);
    expect(folderTree([], [])).toEqual([]);
  });

  it('leaves out one folder by choosing the others, and puts them together again', () => {
    const without = toggleFolder(tree, ['docs', 'media'], 'media/raw', false);
    expect(without).toEqual(['docs', 'media/img', 'media/video']);
    expect(folderState(without, 'media')).toBe('some');
    expect(toggleFolder(tree, without, 'media/raw', true)).toEqual(['docs', 'media']);
    expect(toggleFolder(tree, without, 'media', false)).toEqual(['docs']);
    expect(toggleFolder(tree, without, 'media', true)).toEqual(['docs', 'media']);
  });

  it('can’t leave out a part of a chosen folder below the top', () => {
    const deep = folderTree(available, ['app/web/src']);
    expect(isFixed(['app/web'], 'app/web/src')).toBe(true);
    expect(isFixed(['app'], 'app/web/src')).toBe(false);
    expect(toggleFolder(deep, ['app'], 'app/web/src', false)).toEqual(['app/api']);
    expect(toggleFolder(deep, ['app'], 'app/api', false)).toEqual(['app/web']);
  });

  it('always does what the box says, and nothing to unrelated folders', async () => {
    const folder = fc.constantFrom(...available);
    await fc.assert(
      fc.property(fc.array(fc.tuple(folder, fc.boolean())), folder, fc.boolean(), (steps, path, on) => {
        const before = steps.reduce<string[]>((selection, [at, yes]) => toggleFolder(tree, selection, at, yes), []);
        const after = toggleFolder(tree, before, path, on);
        expect(folderState(after, path)).toBe(on ? 'all' : 'none');
        for (const other of available) {
          const related = other === path || other.startsWith(`${path}/`) || path.startsWith(`${other}/`);
          if (!related) expect(folderState(after, other)).toBe(folderState(before, other));
        }
        expect(sameFolders(after, [...new Set(after)])).toBe(true);
      }),
    );
  });
});
