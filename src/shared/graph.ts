/** Assigns commits to lanes so history can be drawn as a graph. Pure and independent of rendering. */

export interface GraphNode {
  oid: string;
  parents: string[];
}

/** A line from this row's centre to the next row's centre. */
export interface GraphSegment {
  from: number;
  to: number;
  color: number;
}

export interface GraphRow {
  lane: number;
  color: number;
  segments: GraphSegment[];
}

export interface GraphLayout {
  rows: GraphRow[];
  /** Number of lanes used at the widest point. */
  laneCount: number;
}

interface Lane {
  /** The commit this lane is heading towards. */
  target: string;
  color: number;
}

/**
 * Lays out commits that are ordered children-first, as `git log --topo-order` prints them.
 * Parents that are missing from the list, for example because the log is cut off, keep their
 * lane open to the end.
 */
export function layoutGraph(commits: readonly GraphNode[]): GraphLayout {
  const rows: GraphRow[] = [];
  let lanes: (Lane | null)[] = [];
  let nextColor = 0;
  let laneCount = 0;

  commits.forEach((commit, index) => {
    let lane = lanes.findIndex((l) => l?.target === commit.oid);
    let color: number;
    if (lane === -1) {
      lane = firstFree(lanes);
      color = nextColor++;
    } else {
      color = lanes[lane]!.color;
    }

    // Every lane that was heading for this commit ends here.
    const after: (Lane | null)[] = lanes.map((l) => (l?.target === commit.oid ? null : l));
    while (after.length <= lane) after.push(null);

    const starts: { to: number; color: number }[] = [];
    const parents = [...new Set(commit.parents)];
    parents.forEach((parent, parentIndex) => {
      if (parentIndex === 0) {
        after[lane] = { target: parent, color };
        starts.push({ to: lane, color });
        return;
      }
      const existing = after.findIndex((l) => l?.target === parent);
      if (existing !== -1) {
        starts.push({ to: existing, color: after[existing]!.color });
        return;
      }
      const free = firstFree(after);
      const created = { target: parent, color: nextColor++ };
      after[free] = created;
      starts.push({ to: free, color: created.color });
    });

    const nextOid = commits[index + 1]?.oid;
    const landing = landingLane(after, nextOid);
    const destination = (position: number) =>
      after[position]?.target === nextOid && landing !== -1 ? landing : position;

    const segments: GraphSegment[] = [];
    after.forEach((l, position) => {
      const passesThrough = l !== null && lanes[position] === l;
      if (passesThrough) segments.push({ from: position, to: destination(position), color: l.color });
    });
    for (const start of starts) {
      segments.push({ from: lane, to: destination(start.to), color: start.color });
    }

    rows.push({ lane, color, segments });
    laneCount = Math.max(laneCount, after.length);
    lanes = trimTrailingGaps(after);
  });

  return { rows, laneCount };
}

function firstFree(lanes: readonly (Lane | null)[]): number {
  const free = lanes.indexOf(null);
  return free === -1 ? lanes.length : free;
}

function landingLane(lanes: readonly (Lane | null)[], oid: string | undefined): number {
  return oid === undefined ? -1 : lanes.findIndex((l) => l?.target === oid);
}

function trimTrailingGaps(lanes: (Lane | null)[]): (Lane | null)[] {
  let end = lanes.length;
  while (end > 0 && lanes[end - 1] === null) end--;
  return lanes.slice(0, end);
}
