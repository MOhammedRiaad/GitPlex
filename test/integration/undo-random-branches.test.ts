import { describe } from 'vitest';
import { undoesExactly } from '../helpers/randomUndo';

describe('undo after working with branches, from any starting point', () => {
  undoesExactly(
    { type: 'switchBranch', branch: 'side' },
    { type: 'createBranch', name: 'fresh', checkout: true },
    { type: 'deleteBranch', branch: 'side', force: false },
  );
});
