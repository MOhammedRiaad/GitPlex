import { describe } from 'vitest';
import { undoesExactly } from '../helpers/randomUndo';

describe('undo after combining commits and going back, from any starting point', () => {
  undoesExactly(
    async (test) => ({ type: 'combineCommits', commit: await test.git('rev-parse', 'HEAD~1'), message: 'One' }),
    async (test) => ({ type: 'goBack', commit: await test.git('rev-parse', 'HEAD~1'), message: 'Back' }),
  );
});
