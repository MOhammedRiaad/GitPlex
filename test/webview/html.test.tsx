import { expect, it } from 'vitest';
import { escapeAttribute } from '../../src/host/html';

it('keeps a file name from breaking out of the attribute it’s in', () => {
  const name = JSON.stringify({ path: `"><script>alert('&')</script>` });
  const escaped = escapeAttribute(name);
  expect(escaped).not.toMatch(/["<>]/);
  document.body.innerHTML = `<p data-target="${escaped}"></p>`;
  expect(document.querySelector('p')!.dataset['target']).toBe(name);
  expect(document.querySelector('script')).toBeNull();
});
