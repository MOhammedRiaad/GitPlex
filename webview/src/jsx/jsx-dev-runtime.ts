/** For tests and development builds. */
import type { ElementType, Key } from 'react';
import * as react from 'react/jsx-dev-runtime';
import { shownProps } from './shown';

export const Fragment = react.Fragment;

export function jsxDEV(type: ElementType, props: Record<string, unknown>, key: Key | undefined, isStatic: boolean, source?: unknown, self?: unknown) {
  return react.jsxDEV(type, shownProps(type, props), key, isStatic, source as never, self);
}
