import { describe } from 'vitest';
import { FILES, undoesExactly } from '../helpers/randomUndo';

describe('undo after merging or discarding, from any starting point', () => {
  undoesExactly(
    { type: 'discard', paths: FILES },
    { type: 'stash', message: 'Random', untracked: true },
    { type: 'merge', source: 'side', strategy: 'auto' },
    { type: 'merge', source: 'side', strategy: 'squash' },
  );
});
