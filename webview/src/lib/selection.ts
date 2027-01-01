/** Which rows of the commit list are selected. Every function leaves the state it was given alone. */

/** The host takes no more in one request. */
export const MAX_SELECTED = 200;

export interface Selection {
  /** Where the keyboard is. Not always one of the chosen. */
  active: string | null;
  /** Where a range starts. */
  anchor: string | null;
  chosen: ReadonlySet<string>;
}

/** The rows as listed, with the position of each. */
export interface Listed {
  oids: readonly string[];
  index: ReadonlyMap<string, number>;
}

export const NOTHING: Selection = { active: null, anchor: null, chosen: new Set() };

/** A plain click or arrow. */
export const only = (oid: string): Selection => ({ active: oid, anchor: oid, chosen: new Set([oid]) });

/** Adds or removes one. Null when that would be too many. */
export function toggle({ chosen }: Selection, oid: string): Selection | null {
  const next = new Set(chosen);
  if (!next.delete(oid)) {
    if (next.size >= MAX_SELECTED) return null;
    next.add(oid);
  }
  return { active: oid, anchor: oid, chosen: next };
}

/** Everything from the anchor to `oid`, on top of what’s chosen with `add`. Null when that would be too many. */
export function extend(selection: Selection, { oids, index }: Listed, oid: string, add = false): Selection | null {
  const to = index.get(oid);
  if (to === undefined) return selection;
  const at = (candidate: string | null) => (candidate === null ? undefined : index.get(candidate));
  const from = at(selection.anchor) ?? at(selection.active) ?? to;
  const [first, last] = from < to ? [from, to] : [to, from];
  // Asked first, so that a range over the whole history isn’t built only to be refused.
  if (last - first >= MAX_SELECTED) return null;
  const chosen = new Set(add ? selection.chosen : []);
  for (let i = first; i <= last; i++) chosen.add(oids[i]!);
  return chosen.size > MAX_SELECTED ? null : { active: oid, anchor: oids[from]!, chosen };
}

/** Moves the active row, and leaves the selection as it is. */
export const moveTo = (selection: Selection, oid: string): Selection => ({ ...selection, active: oid });

/** Back to the active one alone. */
export const collapse = (selection: Selection): Selection => (selection.active === null ? selection : only(selection.active));

/** Takes one out of the selection. */
export function remove(selection: Selection, oid: string): Selection {
  const chosen = new Set(selection.chosen);
  chosen.delete(oid);
  const [first = null] = chosen;
  if (chosen.size === 1) return only(first!);
  const keep = (candidate: string | null) => (candidate === oid ? first : candidate);
  return { active: keep(selection.active), anchor: keep(selection.anchor), chosen };
}

/** Without the commits that are gone. The same object when none is. */
export function prune(selection: Selection, has: (oid: string) => boolean): Selection {
  const { active, anchor } = selection;
  const chosen = [...selection.chosen].filter(has);
  const gone = (oid: string | null) => oid !== null && !has(oid);
  if (chosen.length === selection.chosen.size && !gone(active) && !gone(anchor)) return selection;
  const next = gone(active) ? (chosen[0] ?? null) : active;
  return { active: next, anchor: gone(anchor) ? next : anchor, chosen: new Set(chosen) };
}
