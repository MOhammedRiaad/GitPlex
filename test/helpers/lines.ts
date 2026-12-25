import type { DiffLine, LineSide, OperationRequest } from '../../src/shared/types';
import type { TestRepo } from './testRepo';

type LinesType = 'stageLines' | 'unstageLines' | 'discardLines';

/** An action on the changed lines that `choose` picks, as the interface would send it. */
export async function linesRequest(
  test: TestRepo,
  type: LinesType,
  path: string,
  choose: (line: DiffLine, index: number) => boolean,
): Promise<Extract<OperationRequest, { type: LinesType }>> {
  const side: LineSide = type === 'unstageLines' ? 'staged' : 'unstaged';
  const diff = await test.service.fileDiff(path, side);
  if (diff.status !== 'lines') throw new Error(`No lines: ${JSON.stringify(diff)}`);
  const lines = diff.hunks
    .flatMap((hunk) => hunk.lines)
    .flatMap((line, index) => (line.kind !== 'context' && choose(line, index) ? [index] : []));
  return { type, path, diff: diff.id, lines };
}

/** Exact staged content, or null when the file isn't staged. */
export async function stagedContent(test: TestRepo, path: string): Promise<string | null> {
  const { stdout, code } = await test.runner.runBuffer(test.root, ['cat-file', 'blob', `:${path}`], { okCodes: [0, 128] });
  return code === 0 ? stdout.toString('latin1') : null;
}
