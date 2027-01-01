import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { collapse, extend, type Listed, MAX_SELECTED, moveTo, NOTHING, only, prune, remove, type Selection, toggle } from '../../webview/src/lib/selection';

const rows = (...oids: string[]): Listed => ({ oids, index: new Map(oids.map((oid, i) => [oid, i])) });
const list = rows('a', 'b', 'c', 'd', 'e');
const chosen = (selection: Selection | null) => [...selection!.chosen].sort();

describe('selecting commits', () => {
  it('starts over with a plain click', () => {
    expect(only('b')).toEqual({ active: 'b', anchor: 'b', chosen: new Set(['b']) });
  });

  it('adds and removes one, which becomes the start of the next range', () => {
    const two = toggle(only('b'), 'd')!;
    expect(chosen(two)).toEqual(['b', 'd']);
    expect(two).toMatchObject({ active: 'd', anchor: 'd' });
    const one = toggle(two, 'd')!;
    // Removed, but still where the range starts.
    expect(chosen(one)).toEqual(['b']);
    expect(one).toMatchObject({ active: 'd', anchor: 'd' });
    expect(chosen(extend(one, list, 'e'))).toEqual(['d', 'e']);
    expect(chosen(toggle(only('a'), 'a'))).toEqual([]);
  });

  it('extends down and up from the anchor, and keeps the anchor', () => {
    const down = extend(only('c'), list, 'e')!;
    expect(chosen(down)).toEqual(['c', 'd', 'e']);
    expect(down).toMatchObject({ active: 'e', anchor: 'c' });
    const up = extend(down, list, 'a')!;
    expect(chosen(up)).toEqual(['a', 'b', 'c']);
    expect(up).toMatchObject({ active: 'a', anchor: 'c' });
  });

  it('adds the range to what’s chosen', () => {
    const added = extend(toggle(only('a'), 'c')!, list, 'e', true)!;
    expect(chosen(added)).toEqual(['a', 'c', 'd', 'e']);
    expect(added.anchor).toBe('c');
  });

  it('takes the active one, or the row itself, for a missing anchor', () => {
    expect(chosen(extend(NOTHING, list, 'c'))).toEqual(['c']);
    expect(chosen(extend({ ...NOTHING, active: 'b' }, list, 'c'))).toEqual(['b', 'c']);
    expect(chosen(extend(only('gone'), list, 'c'))).toEqual(['c']);
    const selection = only('a');
    expect(extend(selection, list, 'gone')).toBe(selection);
  });

  it('moves the active one without selecting, and goes back to it alone', () => {
    const moved = moveTo(extend(only('a'), list, 'c')!, 'e');
    expect(chosen(moved)).toEqual(['a', 'b', 'c']);
    expect(moved.active).toBe('e');
    expect(collapse(moved)).toEqual(only('e'));
    expect(collapse(NOTHING)).toBe(NOTHING);
  });

  it('takes one out, and leaves the last one selected on its own', () => {
    const three = extend(only('a'), list, 'c')!;
    const two = remove(three, 'c');
    expect(two).toEqual({ active: 'a', anchor: 'a', chosen: new Set(['a', 'b']) });
    expect(remove(two, 'a')).toEqual(only('b'));
  });

  it('forgets commits that are gone', () => {
    const three = extend(only('a'), list, 'c')!;
    const has = (...gone: string[]) => (oid: string) => !gone.includes(oid);
    expect(prune(three, has('e'))).toBe(three);
    expect(prune(three, has('c'))).toEqual({ active: 'a', anchor: 'a', chosen: new Set(['a', 'b']) });
    expect(prune(three, has('a'))).toEqual({ active: 'c', anchor: 'c', chosen: new Set(['b', 'c']) });
    expect(prune(three, () => false)).toEqual(NOTHING);
    expect(prune(NOTHING, () => false)).toBe(NOTHING);
    // The active one can be gone without having been chosen.
    expect(prune(moveTo(three, 'e'), has('e')).active).toBe('a');
  });

  it(`takes up to ${MAX_SELECTED}, and refuses more`, () => {
    const long = rows(...Array.from({ length: 10_000 }, (_, i) => String(i)));
    const full = extend(only('0'), long, String(MAX_SELECTED - 1))!;
    expect(full.chosen.size).toBe(MAX_SELECTED);
    expect(extend(only('0'), long, String(MAX_SELECTED))).toBeNull();
    expect(extend(only('0'), long, '9999')).toBeNull();
    expect(toggle(full, '500')).toBeNull();
    expect(extend(full, long, '199', true)!.chosen.size).toBe(MAX_SELECTED);
    // A short range on top of too much of it.
    expect(extend(toggle(toggle(full, '199')!, '900')!, long, '901', true)).toBeNull();
    // Taking away still works.
    expect(toggle(full, '3')!.chosen.size).toBe(MAX_SELECTED - 1);
  });

  it('behaves like a list of ticks', () => {
    const size = 12;
    const oids = Array.from({ length: size }, (_, i) => String(i));
    const listed = rows(...oids);
    const row = fc.integer({ min: 0, max: size - 1 });
    const gesture = fc.oneof(
      fc.record({ kind: fc.constantFrom('only' as const, 'toggle' as const, 'move' as const, 'extend' as const, 'add' as const), row }),
      fc.record({ kind: fc.constant('collapse' as const), row }),
    );
    fc.assert(
      fc.property(fc.array(gesture, { maxLength: 40 }), (gestures) => {
        let selection = NOTHING;
        const ticks = oids.map(() => false);
        let active = -1;
        let anchor = -1;
        for (const { kind, row: at } of gestures) {
          const oid = oids[at]!;
          if (kind === 'only') {
            selection = only(oid);
            ticks.fill(false);
            ticks[at] = true;
            active = anchor = at;
          } else if (kind === 'toggle') {
            selection = toggle(selection, oid)!;
            ticks[at] = !ticks[at];
            active = anchor = at;
          } else if (kind === 'move') {
            selection = moveTo(selection, oid);
            active = at;
          } else if (kind === 'collapse') {
            selection = collapse(selection);
            if (active !== -1) {
              ticks.fill(false);
              ticks[active] = true;
              anchor = active;
            }
          } else {
            selection = extend(selection, listed, oid, kind === 'add')!;
            if (anchor === -1) anchor = active === -1 ? at : active;
            if (kind === 'extend') ticks.fill(false);
            for (let i = Math.min(anchor, at); i <= Math.max(anchor, at); i++) ticks[i] = true;
            active = at;
          }
          expect(chosen(selection)).toEqual(oids.filter((_, i) => ticks[i]).sort());
          expect(selection.active).toBe(oids[active] ?? null);
          expect(selection.anchor).toBe(oids[anchor] ?? null);
        }
      }),
    );
  });
});
