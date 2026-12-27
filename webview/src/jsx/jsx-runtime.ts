import type { ElementType, Key } from 'react';
import * as react from 'react/jsx-runtime';
import { shownProps } from './shown';

export const Fragment = react.Fragment;

export function jsx(type: ElementType, props: Record<string, unknown>, key?: Key) {
  return react.jsx(type, shownProps(type, props), key);
}

export function jsxs(type: ElementType, props: Record<string, unknown>, key?: Key) {
  return react.jsxs(type, shownProps(type, props), key);
}
