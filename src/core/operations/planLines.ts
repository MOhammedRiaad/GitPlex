import type { FileChange, OperationRequest } from '../../shared/types';
import { changedLines, selectLines, toText } from '../git/patch';
import type { PlanContext } from './context';
import { accept, type Planned, refuse, step, UNDO_YES } from './planning';

/** Staging, unstaging and discarding single lines. Git gets the chosen lines as a patch. */

export type LinesRequest = Extract<OperationRequest, { type: 'stageLines' | 'unstageLines' | 'discardLines' }>;

const APPLY = ['apply', '--whitespace=nowarn'];
/** Takes lines out of what’s staged. */
export const UNSTAGE_LINES = [...APPLY, '--cached', '--reverse', '-'];

const WORDING = {
  stageLines: { verb: 'Stage', past: 'Staged', args: [...APPLY, '--cached', '-'], direction: 'forward' },
  unstageLines: { verb: 'Unstage', past: 'Unstaged', args: UNSTAGE_LINES, direction: 'reverse' },
  discardLines: { verb: 'Discard', past: 'Discarded', args: [...APPLY, '--reverse', '-'], direction: 'reverse' },
} as const;

export function linesSide(type: LinesRequest['type']): 'staged' | 'unstaged' {
  return type === 'unstageLines' ? 'staged' : 'unstaged';
}

/** Whether a request is about the lines of a file, and which file that is. */
export function isLinesRequest(request: OperationRequest): request is LinesRequest {
  return request.type in WORDING;
}

export function changedFile(request: LinesRequest, files: { staged: FileChange[]; unstaged: FileChange[] }) {
  return files[linesSide(request.type)].find((file) => file.path === request.path);
}

export function planLines(request: LinesRequest, { state, lines, unrecoverable }: PlanContext): Planned {
  if (!lines || !lines.ok) return refuse(lines?.reason ?? 'There are no changes in this file anymore.');
  const { patch } = lines;
  if (patch.id !== request.diff) {
    return refuse('This file changed since you chose the lines, so nothing happened.', 'Choose the lines again.');
  }
  const possible = new Set(changedLines(patch));
  const chosen = new Set(request.lines.filter((index) => possible.has(index)));
  if (chosen.size === 0) return refuse('Choose at least one line first.');

  const { verb, past, args, direction } = WORDING[request.type];
  const input = selectLines(patch, chosen, direction);
  const what = chosen.size === 1 ? '1 line' : `${chosen.size} lines`;
  const shared = {
    title: `${verb} ${what}`,
    steps: [step([...args], 'Reads the lines below as a patch and applies only those.')],
    patch: toText(input),
    input: Buffer.from(input, 'latin1'),
    confirmLabel: `${verb} ${what}`,
    label: `${verb} ${what} in ${request.path}`,
    doneMessage: `${past} ${what} in ${request.path}.`,
    state,
  };
  if (request.type === 'discardLines') {
    const tooLarge = unrecoverable.includes(request.path);
    return accept({
      ...shared,
      summary: `Removes these changes from “${request.path}”. Your other changes stay.`,
      risk: 'danger',
      warnings: tooLarge ? ['Undo can’t bring these lines back, because the file is larger than the restore point limit.'] : [],
      undo: state.inProgress
        ? { available: false, note: `Undo isn’t available during a ${state.inProgress}.` }
        : tooLarge
          ? { available: false, note: 'You can’t undo this.' }
          : UNDO_YES,
    });
  }
  const staging = request.type === 'stageLines';
  return accept({
    ...shared,
    summary: staging
      ? 'Marks only these lines to be part of your next commit. The rest of the file waits.'
      : 'Leaves these lines out of your next commit. The file itself doesn’t change.',
    risk: 'routine',
    undo: { available: false, note: `You can ${staging ? 'unstage' : 'stage'} the lines again at any time.` },
    restorePoint: false,
  });
}
