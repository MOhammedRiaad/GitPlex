import type { CSSProperties } from 'react';
import { withoutHidden } from '../../../src/shared/visible';
import { initials, personColor } from '../lib/lanes';

/** Makes it easy to see who made which commit. Decorative, because the name is always next to it. */
export function Avatar({ name, email }: { name: string; email: string }) {
  return (
    <span className="avatar" style={{ '--tone': personColor(email) } as CSSProperties} aria-hidden="true">
      {initials(withoutHidden(name))}
    </span>
  );
}
