import { describe } from 'vitest';
import { undoesExactly } from '../helpers/randomUndo';

const author = { name: 'Zoë', email: 'zoe@example.com', newer: true };

describe('undo after copying commits and changing authors, from any starting point', () => {
  undoesExactly(
    async (test) => ({ type: 'copyCommits', commits: [await test.git('rev-parse', 'side')] }),
    async (test) => ({ type: 'changeAuthor', commit: await test.git('rev-parse', 'HEAD'), ...author }),
    async (test) => ({ type: 'changeAuthor', commit: await test.git('rev-parse', 'HEAD~1'), ...author }),
    { type: 'deleteBranches', branches: ['side'] },
  );
});
