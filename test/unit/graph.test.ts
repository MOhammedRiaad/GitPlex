import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type GraphLayout, type GraphNode, layoutGraph } from '../../src/shared/graph';

const node = (oid: string, ...parents: string[]): GraphNode => ({ oid, parents });
const lanes = (layout: GraphLayout) => layout.rows.map((row) => row.lane);

describe('layoutGraph', () => {
  it('handles an empty history', () => {
    expect(layoutGraph([])).toEqual({ rows: [], laneCount: 0 });
  });

  it('keeps a straight history in one lane and one color', () => {
    const layout = layoutGraph([node('c', 'b'), node('b', 'a'), node('a')]);
    expect(lanes(layout)).toEqual([0, 0, 0]);
    expect(new Set(layout.rows.map((row) => row.color)).size).toBe(1);
    expect(layout.laneCount).toBe(1);
    expect(layout.rows[2]!.segments).toEqual([]);
  });

  it('draws a merge as a branch that leaves and comes back', () => {
    const layout = layoutGraph([node('m', 'b', 'x'), node('x', 'a'), node('b', 'a'), node('a')]);
    expect(lanes(layout)).toEqual([0, 1, 0, 0]);
    expect(layout.rows[0]!.segments.map(({ from, to }) => [from, to])).toEqual([
      [0, 0],
      [0, 1],
    ]);
    expect(layout.rows[2]!.segments.map(({ from, to }) => [from, to])).toEqual([
      [1, 0],
      [0, 0],
    ]);
    expect(layout.laneCount).toBe(2);
  });

  it('gives separate branch tips separate lanes', () => {
    const layout = layoutGraph([node('x', 'a'), node('y', 'a'), node('a')]);
    expect(lanes(layout)).toEqual([0, 1, 0]);
    expect(layout.rows[0]!.color).not.toBe(layout.rows[1]!.color);
  });

  it('reuses a lane once it’s free', () => {
    const layout = layoutGraph([node('x1'), node('y1'), node('z1')]);
    expect(lanes(layout)).toEqual([0, 0, 0]);
    expect(layout.laneCount).toBe(1);
  });

  it('supports merges of more than two branches', () => {
    const layout = layoutGraph([node('m', 'a', 'b', 'c'), node('c', 'r'), node('b', 'r'), node('a', 'r'), node('r')]);
    expect(layout.laneCount).toBe(3);
    expect(layout.rows[0]!.segments).toHaveLength(3);
  });

  it('keeps lanes open for parents that aren’t loaded', () => {
    const layout = layoutGraph([node('b', 'missing')]);
    expect(layout.rows[0]!.segments).toEqual([{ from: 0, to: 0, color: 0 }]);
  });

  it('ignores a parent that’s listed twice', () => {
    expect(layoutGraph([node('b', 'a', 'a'), node('a')]).rows[0]!.segments).toHaveLength(1);
  });

  /** Random histories: commit i may have any later commits as parents. */
  const history = fc
    .integer({ min: 1, max: 40 })
    .chain((size) =>
      fc.tuple(
        ...Array.from({ length: size }, (_, i) =>
          i === size - 1
            ? fc.constant([] as number[])
            : fc.uniqueArray(fc.integer({ min: i + 1, max: size - 1 }), { maxLength: 3 }),
        ),
      ),
    )
    .map((parents) => parents.map((list, i) => node(`c${i}`, ...list.map((p) => `c${p}`))));

  it('connects every commit to each of its parents by an unbroken line', async () => {
    await fc.assert(
      fc.property(history, (commits) => {
        const { rows } = layoutGraph(commits);
        const rowOf = new Map(commits.map((c, i) => [c.oid, i]));
        commits.forEach((commit, start) => {
          for (const parent of commit.parents) {
            const end = rowOf.get(parent)!;
            // Follow each line, by color, from the commit down to the parent's row.
            let positions = new Set(
              rows[start]!.segments.filter((s) => s.from === rows[start]!.lane).map((s) => `${s.to}/${s.color}`),
            );
            for (let row = start + 1; row < end; row++) {
              positions = new Set(
                rows[row]!.segments
                  .filter((s) => positions.has(`${s.from}/${s.color}`))
                  .map((s) => `${s.to}/${s.color}`),
              );
            }
            expect([...positions].some((p) => p.startsWith(`${rows[end]!.lane}/`))).toBe(true);
          }
        });
      }),
      { numRuns: 300 },
    );
  });

  it('never draws outside the reported width', async () => {
    await fc.assert(
      fc.property(history, (commits) => {
        const { rows, laneCount } = layoutGraph(commits);
        for (const row of rows) {
          expect(row.lane).toBeLessThan(laneCount);
          for (const s of row.segments) expect(Math.max(s.from, s.to)).toBeLessThan(laneCount);
        }
      }),
    );
  });

  it('never puts a line that passes by on top of a commit', async () => {
    await fc.assert(
      fc.property(history, (commits) => {
        const { rows } = layoutGraph(commits);
        for (let i = 1; i < rows.length; i++) {
          const arriving = rows[i - 1]!.segments.filter((s) => s.to === rows[i]!.lane);
          const leaving = rows[i]!.segments.filter((s) => s.from === rows[i]!.lane);
          // Whatever leaves the commit's position belongs to one of its parents.
          expect(leaving.length).toBeLessThanOrEqual(new Set(commits[i]!.parents).size);
          if (arriving.length === 0) expect(commits.slice(0, i).some((c) => c.parents.includes(commits[i]!.oid))).toBe(false);
        }
      }),
    );
  });
});
