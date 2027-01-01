import { type PointerEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** The list scrolls while the pointer is this close to its top or bottom, or beyond. */
const EDGE = 32;
/** Between two rows, as in the styles. */
const GAP = 4;
/** Pixels in one frame, at the edge or beyond. */
const SPEED = 12;

/**
 * Where a dragged row ends up when it’s let go at `y`: after all other rows whose middle is above that.
 * `middles` are those of every row from the top, and `from` is the dragged one.
 */
export function placeFor(middles: readonly number[], from: number, y: number): number {
  return middles.filter((middle, index) => index !== from && middle < y).length;
}

export interface Drag {
  /** Rows are counted from the top. */
  from: number;
  to: number;
  /** How far the row is from where it was, in pixels. */
  offset: number;
  /** How much room it takes among the others. */
  size: number;
}

/** How far the other rows move aside, which opens a gap where the dragged one will land. */
export function makeRoom({ from, to, size }: Drag, index: number): number {
  if (index > from && index <= to) return -size;
  return index < from && index >= to ? size : 0;
}

interface Pointer extends Drag {
  id: number;
  handle: HTMLElement;
  startY: number;
  startScroll: number;
  y: number;
  /** The frame that scrolls next, or 0. */
  frame: number;
  stopListening(): void;
}

/**
 * Lets the rows of a list be dragged by a handle. Nothing is moved before the pointer is let go, and `order`
 * says when the rows changed in another way, which ends the drag. The list has to be positioned, so that
 * `offsetTop` of its rows counts from its top.
 */
export function useDragOrder(list: RefObject<HTMLElement | null>, order: string, onDrop: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const pointer = useRef<Pointer | null>(null);
  const drop = useRef(onDrop);
  drop.current = onDrop;

  const end = useCallback((dropped: boolean) => {
    const current = pointer.current;
    if (!current) return;
    pointer.current = null;
    if (current.frame) cancelAnimationFrame(current.frame);
    current.stopListening();
    const { handle, id, from, to } = current;
    if (typeof handle.hasPointerCapture === 'function' && handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    setDrag(null);
    if (dropped && from !== to) drop.current(from, to);
  }, []);

  const update = useCallback(() => {
    const current = pointer.current;
    const element = list.current;
    if (!current || !element) return;
    const rows = [...element.children] as HTMLElement[];
    const row = rows[current.from]!;
    const last = rows.at(-1)!;
    const y = current.y - element.getBoundingClientRect().top - element.clientTop + element.scrollTop;
    current.to = placeFor(rows.map((item) => item.offsetTop + item.offsetHeight / 2), current.from, y);
    // Further than the ends of the list, the row would make it longer, and it could be scrolled forever.
    const lowest = rows[0]!.offsetTop - row.offsetTop;
    const highest = last.offsetTop + last.offsetHeight - row.offsetTop - row.offsetHeight;
    current.offset = Math.min(highest, Math.max(lowest, current.y - current.startY + element.scrollTop - current.startScroll));
    setDrag({ from: current.from, to: current.to, offset: current.offset, size: current.size });
  }, [list]);

  const scroll = useCallback(() => {
    const step = () => {
      const current = pointer.current;
      const element = list.current;
      if (!current || !element) return;
      current.frame = 0;
      const speed = scrollSpeed(element.getBoundingClientRect(), current.y);
      if (!speed) return;
      const before = element.scrollTop;
      element.scrollTop = before + speed;
      // At the end there’s nothing to wait for.
      if (element.scrollTop === before) return;
      update();
      current.frame = requestAnimationFrame(step);
    };
    const current = pointer.current;
    const element = list.current;
    if (current && element && !current.frame && scrollSpeed(element.getBoundingClientRect(), current.y)) {
      current.frame = requestAnimationFrame(step);
    }
  }, [list, update]);

  useLayoutEffect(() => end(false), [order, end]);
  useEffect(() => () => end(false), [end]);

  const handle = (index: number) => ({
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || pointer.current || !list.current) return;
      // Otherwise it selects text on the way.
      event.preventDefault();
      const target = event.currentTarget;
      if (typeof target.setPointerCapture === 'function') target.setPointerCapture(event.pointerId);
      // Escape ends the drag, and must not also close the dialog around the list. So this gets it first.
      const escape = (key: KeyboardEvent) => {
        if (key.key !== 'Escape') return;
        key.preventDefault();
        key.stopPropagation();
        end(false);
        window.addEventListener('keydown', ignoreHeldEscape, true);
      };
      window.addEventListener('keydown', escape, true);
      pointer.current = {
        id: event.pointerId,
        handle: target,
        from: index,
        to: index,
        offset: 0,
        size: (list.current.children[index] as HTMLElement).offsetHeight + GAP,
        startY: event.clientY,
        startScroll: list.current.scrollTop,
        y: event.clientY,
        frame: 0,
        stopListening: () => window.removeEventListener('keydown', escape, true),
      };
      setDrag({ from: index, to: index, offset: 0, size: pointer.current.size });
    },
    onPointerMove(event: PointerEvent) {
      if (pointer.current?.id !== event.pointerId) return;
      pointer.current.y = event.clientY;
      update();
      scroll();
    },
    onPointerUp(event: PointerEvent) {
      if (pointer.current?.id !== event.pointerId) return;
      pointer.current.y = event.clientY;
      update();
      end(true);
    },
    onPointerCancel(event: PointerEvent) {
      if (pointer.current?.id === event.pointerId) end(false);
    },
    onLostPointerCapture(event: PointerEvent) {
      if (pointer.current?.id === event.pointerId) end(false);
    },
  });

  // The wheel moves the rows under a pointer that stays still.
  return { drag, handle, onScroll: update };
}

/** A key that’s still held comes again and again, and would close the dialog after the drag ended. */
function ignoreHeldEscape(key: KeyboardEvent) {
  if (key.key === 'Escape' && key.repeat) {
    key.preventDefault();
    key.stopPropagation();
  } else window.removeEventListener('keydown', ignoreHeldEscape, true);
}

function scrollSpeed({ top, bottom, height }: DOMRect, y: number): number {
  // Without a size there are no edges.
  if (height <= 0) return 0;
  const near = (distance: number) => Math.ceil(SPEED * Math.min(1, Math.max(0, EDGE - distance) / EDGE));
  return near(bottom - y) - near(y - top);
}
