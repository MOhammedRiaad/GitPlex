import type { ChosenLines, DiffLine } from '../../src/shared/types';
import type { TestRepo } from './testRepo';

type Choose = (line: DiffLine) => boolean;
export const committedContent = async (test: TestRepo, revision: string) => {
  const { stdout } = await test.runner.runBuffer(test.root, ['cat-file', 'blob', revision]);
  return stdout.toString('utf8');
};

/** The changed lines of a commit that `choose` picks, as the interface would send them. */
export async function linesOfCommit(test: TestRepo, commit: string, path: string, choose: Choose): Promise<ChosenLines> {
  const diff = await test.service.commitDiff(commit, path);
  if (diff.status !== 'lines') throw new Error(`No lines: ${JSON.stringify(diff)}`);
  const lines = diff.hunks
    .flatMap((hunk) => hunk.lines)
    .flatMap((line, index) => (line.kind !== 'context' && choose(line) ? [index] : []));
  return { path, diff: diff.id, lines };
}

export const splitLines = (commit: string, paths: string[], lines: ChosenLines[]) =>
  ({ type: 'splitCommit', commit, paths, lines, first: 'First half', second: 'Second half' }) as const;

/** Commits everything in the folder, and returns the commit. */
export async function commitAll(test: TestRepo, message: string) {
  await test.git('add', '--all');
  await test.git('commit', '--quiet', '-m', message);
  return test.git('rev-parse', 'HEAD');
}
