/**
 * Everything the interface shows passes through here, because the build uses this folder to create elements.
 * So no component can forget to make hidden characters visible. Values of fields and options stay as they are.
 */
import { createElement, type ReactNode } from 'react';
import { isolationParts, isRightToLeft, startsRightToLeft, visible } from '../../../src/shared/visible';

/** Attributes that people see or hear. */
const SHOWN = ['title', 'aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'alt', 'label'];
/** These hold text only. A textarea holds what somebody edits. */
const TEXT_ONLY = new Set(['option', 'textarea', 'title', 'style', 'text', 'tspan']);

function sentence(text: string): ReactNode {
  const parts = isolationParts(text);
  const nodes = parts.map((part, index) => (index % 2 ? createElement('bdi', { key: index }, part) : part));
  if (nodes.length === 1) return nodes[0];
  if (nodes.length === 3 && !parts[0] && !parts[2]) return nodes[1];
  // One element, so that a row that spaces its parts doesn’t pull the sentence apart.
  return createElement('span', null, ...nodes);
}

function shownChildren(children: unknown, textOnly: boolean): unknown {
  if (typeof children === 'string') {
    const text = visible(children);
    return !textOnly && isRightToLeft(text) ? sentence(text) : text;
  }
  if (!Array.isArray(children)) return children;
  let list: unknown[] = children;
  // A name and the words around it can arrive in pieces, and have to be looked at together.
  if (!textOnly && list.some((child) => typeof child === 'string' && isRightToLeft(child))) {
    list = [];
    for (const child of children as unknown[]) {
      const text = typeof child === 'string' || typeof child === 'number';
      const last = list.at(-1);
      if (text && (typeof last === 'string' || typeof last === 'number')) list[list.length - 1] = `${last}${child}`;
      else list.push(child);
    }
  }
  return list.map((child) => shownChildren(child, textOnly));
}

export function shownProps(type: unknown, props: Record<string, unknown>): Record<string, unknown> {
  // Components get their text as it is. It passes through here again when it reaches an element.
  if (typeof type !== 'string') return props;
  const shown = { ...props };
  const { children } = props;
  // A title or name on its own that gets too long has to lose its end, which is on the left here.
  if (typeof children === 'string' && !('dir' in props) && !TEXT_ONLY.has(type) && startsRightToLeft(children)) shown.dir = 'rtl';
  if ('children' in shown && type !== 'textarea') shown.children = shownChildren(shown.children, TEXT_ONLY.has(type));
  for (const name of SHOWN) {
    const value = shown[name];
    if (typeof value === 'string') shown[name] = visible(value);
  }
  return shown;
}
