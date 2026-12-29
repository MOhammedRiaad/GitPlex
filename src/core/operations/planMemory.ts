import type { OperationRequest } from '../../shared/types';
import type { PlanContext } from './context';
import { accept, type Planned, refuse, step } from './planning';

/** Solutions to conflicts that Git remembers. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

export function planForgetSolution({ path }: Request<'forgetSolution'>, { state, settled }: PlanContext): Planned {
  if (!settled) return refuse('Git didn’t settle this file from memory.', 'It may have changed since. Look at it again.');
  const paths = ['--', path];
  const windows = settled.windowsEndings;
  return accept({
    title: 'Forget and settle again',
    summary: `Forgets how this conflict was solved before, and puts both versions back into “${path}” for you to decide.${
      windows
        ? ' Git can’t find its own memory of files with Windows line endings, so GitPlex removes it from the folder where Git keeps it.'
        : ''
    } Git remembers what you decide now.`,
    steps: [
      ...(windows ? [] : [step(['rerere', 'forget', ...paths], 'Forgets the solution for this file.')]),
      step(['checkout', '--merge', ...paths], 'Puts the conflict back into the file.'),
      // Without this, Git wouldn’t record the new solution.
      ...(windows ? [step(['rerere'], 'Lets Git watch how you solve it now.')] : []),
    ],
    ...(windows ? { forgets: settled.ids } : {}),
    risk: 'caution',
    warnings: ['What’s in the file now is replaced, also anything you changed since Git filled it in.'],
    files: { heading: 'Files affected', paths: [path] },
    undo: {
      available: false,
      note: 'Undo can’t bring back the remembered solution. The file as it is now stays under “Recover lost work”.',
    },
    confirmLabel: 'Forget and settle again',
    label: `Settle ${path} again`,
    doneMessage: 'Forgot the solution. Now choose what to keep in the file.',
    state,
  });
}

export function planForgetAllSolutions({ state, remembered }: PlanContext): Planned {
  if (remembered === 0) return refuse('Git hasn’t remembered any solution here.');
  const count = remembered === 1 ? '1 remembered solution' : `${remembered} remembered solutions`;
  return accept({
    title: 'Forget all solutions',
    summary: `Deletes ${count} from this project. Git then asks you again when such a conflict comes up. Your files and commits stay.`,
    // Git has no command for this.
    steps: [],
    forgetsAll: true,
    risk: 'danger',
    undo: { available: false, note: 'This can’t be undone.' },
    confirmLabel: 'Forget them',
    doneMessage: `Forgot ${count}.`,
    restorePoint: false,
    state,
  });
}
