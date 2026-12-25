import type { OperationRequest } from '../../shared/types';
import { countPlaces, settle } from '../git/conflictFile';
import type { PlanContext } from './context';
import { accept, outsideFlag, type Planned, refuse, step } from './planning';

/** Settling a conflict place by place, without the marks that Git put in the file. */

const places = (count: number) => (count === 1 ? '1 place' : `${count} places`);

export function planPlaces(request: Extract<OperationRequest, { type: 'resolvePlaces' }>, context: PlanContext): Planned {
  const { state, conflict } = context;
  if (!conflict || (!conflict.result.ok && conflict.result.status === 'none')) return refuse('This file has no conflicts anymore.');
  const { result, text } = conflict;
  const changed = refuse('This file changed since you chose, so nothing happened.', 'Choose again.');
  if (!result.ok) return result.status === 'unsupported' ? refuse(result.reason) : changed;
  const total = countPlaces(result.conflict);
  if (result.conflict.id !== request.conflict || request.choices.length !== total) return changed;
  const chosen = request.choices.filter((choice) => choice !== null).length;
  if (chosen === 0) return refuse('Choose what to keep in at least one place.');
  const left = total - chosen;
  const { path } = request;
  return accept({
    title: left === 0 ? 'Resolve a conflict' : 'Save some of your choices',
    summary:
      left === 0
        ? `Writes your choices into “${path}”, takes out Git’s conflict marks and marks the file as resolved.`
        : `Writes your choices for ${places(chosen)} into “${path}”. ${left === 1 ? 'The other one stays' : `The other ${left} stay`} marked as a conflict.`,
    steps: left === 0 ? [step(['add', ...outsideFlag(context), '--', path], 'Marks the file as resolved, after your choices are in it.')] : [],
    writes: { path, content: Buffer.from(settle(text, result.conflict, request.choices), 'latin1') },
    risk: 'safe',
    undo: {
      available: false,
      note: `Changed your mind? ${state.inProgress ? `Abort the ${state.inProgress} to start over, or bring` : 'Bring'} the file back from Recover.`,
    },
    confirmLabel: left === 0 ? 'Resolve file' : 'Save choices',
    label: left === 0 ? `Resolve ${path}` : `Settle ${places(chosen)} in ${path}`,
    doneMessage: left === 0 ? `Resolved ${path}.` : `Saved your choices. ${left === 1 ? '1 place is' : `${left} places are`} left in ${path}.`,
    state,
  });
}
