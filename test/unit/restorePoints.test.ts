import { describe, expect, it } from 'vitest';
import { diffRefs, nextRedo, nextUndo, type RestorePoint, toUndoEntry } from '../../src/core/undo/restorePoints';
import { overlapping } from '../../src/core/undo/transition';

const at = { headRef: null, headOid: null, inProgress: null };
const point = (id: string, kind: RestorePoint['kind'], reverses?: string): RestorePoint => ({
  version: 1,
  id,
  commit: id,
  kind,
  label: `Action ${id}`,
  time: 1,
  ...(reverses ? { reverses } : {}),
  before: at,
  after: at,
  refs: [],
  settings: [],
  trees: { beforeWorktree: 't', beforeIndex: 't', afterWorktree: 't', afterIndex: 't' },
});

describe('choosing what to undo and redo', () => {
  it('has nothing to do at first', () => {
    expect(nextUndo([])).toBeNull();
    expect(nextRedo([])).toBeNull();
    expect(toUndoEntry(null)).toBeNull();
  });

  it('undoes the newest action first, then the one before', () => {
    expect(nextUndo([point('1', 'operation'), point('2', 'operation')])?.id).toBe('2');
    expect(nextUndo([point('1', 'operation'), point('2', 'operation'), point('3', 'undo', '2')])?.id).toBe('1');
  });

  it('redoes the newest undo first', () => {
    const points = [point('1', 'operation'), point('2', 'operation'), point('3', 'undo', '2'), point('4', 'undo', '1')];
    expect(nextRedo(points)?.id).toBe('4');
    expect(nextRedo(points.slice(0, 3))?.id).toBe('3');
  });

  it('can’t redo after a new action', () => {
    expect(nextRedo([point('1', 'operation'), point('2', 'undo', '1'), point('3', 'operation')])).toBeNull();
    expect(nextRedo([point('1', 'operation'), point('2', 'undo', '1'), point('3', 'snapshot')])).toBeNull();
  });

  it('never offers to undo a snapshot', () => {
    expect(nextUndo([point('1', 'snapshot')])).toBeNull();
  });

  it('describes the entry for the interface', () => {
    expect(toUndoEntry(point('7', 'operation'))).toEqual({ id: '7', label: 'Action 7', time: 1 });
  });
});

describe('diffRefs', () => {
  it('reports created, moved and deleted refs, and nothing else', () => {
    const before = new Map([['same', '1'], ['moved', '1'], ['deleted', '1']]);
    const after = new Map([['same', '1'], ['moved', '2'], ['created', '1']]);
    expect(diffRefs(before, after)).toEqual([
      { ref: 'created', before: null, after: '1' },
      { ref: 'deleted', before: '1', after: null },
      { ref: 'moved', before: '1', after: '2' },
    ]);
  });
});

describe('overlapping', () => {
  const paths = (...list: string[]) => list.map((path) => ({ path }));

  it('finds the same file on both sides', () => {
    expect(overlapping(paths('a', 'b'), paths('b', 'c'))).toEqual(['b']);
  });

  it('finds a file that became a folder, and the other way round', () => {
    expect(overlapping(paths('a'), paths('a/b/c'))).toEqual(['a']);
    expect(overlapping(paths('a/b/c'), paths('a'))).toEqual(['a/b/c']);
  });

  it('isn’t fooled by similar names', () => {
    expect(overlapping(paths('ab'), paths('a', 'a/b', 'abc'))).toEqual([]);
  });
});
