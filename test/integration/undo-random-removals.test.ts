import { describe } from 'vitest';
import { undoesExactly } from '../helpers/randomUndo';

describe('undo after removing files from the history and reverting several commits, from any starting point', () => {
  undoesExactly(
    { type: 'removeFromHistory', path: 'dir', ignore: true },
    { type: 'removeFromHistory', path: 'README.md', ignore: false },
    async (test) => ({ type: 'revertCommits', commits: [await test.git('rev-parse', 'HEAD')] }),
  );
});
