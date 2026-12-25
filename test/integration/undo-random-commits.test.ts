import { describe } from 'vitest';
import { undoesExactly } from '../helpers/randomUndo';

describe('undo after changing commits, from any starting point', () => {
  undoesExactly(
    { type: 'commit', message: 'Random', amend: false, all: false },
    { type: 'commit', message: 'Random', amend: false, all: true },
    { type: 'commit', message: '', amend: true, all: false },
    { type: 'uncommit' },
  );
});
