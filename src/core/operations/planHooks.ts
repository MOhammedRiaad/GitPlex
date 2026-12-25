import type { NewHook, OperationRequest } from '../../shared/types';
import type { PlanContext } from './context';
import { accept, type Planned, refuse } from './planning';

/** Commands that Git runs by itself, which Git calls hooks. They’re files, so no Git command changes them. */

const MOMENTS: Record<NewHook, { before: string; stops: string }> = {
  'pre-commit': { before: 'before each commit', stops: 'commit' },
  'pre-push': { before: 'before each push', stops: 'push' },
};

export function hookScript(name: NewHook, command: string): string {
  const { before, stops } = MOMENTS[name];
  return ['#!/bin/sh', `# Runs ${before}. When it fails, there’s no ${stops}.`, command, ''].join('\n');
}

const SHARED = 'Open it there, because changes affect everyone who uses it.';

export function planAddHook(request: Extract<OperationRequest, { type: 'addHook' }>, { state, hooks }: PlanContext): Planned {
  if (!hooks) return refuse('The folder for checks wasn’t found.');
  const command = request.command.trim();
  if (!command) return refuse('Enter the command to run.', 'For example “npm test”.');
  if (/[\n\r\0]/.test(command)) return refuse('Enter the command on one line.');
  if (hooks.shared) return refuse(`This project keeps its checks in “${hooks.folder}”.`, SHARED);
  const { before, stops } = MOMENTS[request.name];
  if (hooks.items.some((hook) => hook.name === request.name)) {
    return refuse(`There’s already a check ${before}.`, 'Open it and add your command there.');
  }
  return accept({
    title: 'Add a check',
    summary: `Runs “${command}” ${before} in this repository. If the command fails, Git doesn’t ${stops}. Only this computer has the check.`,
    steps: [],
    content: hookScript(request.name, command),
    // Adding a hook runs a shell command automatically on future commits/pushes, so always preview it.
    risk: 'caution',
    undo: { available: false, note: 'You can turn the check off at any time.' },
    confirmLabel: 'Add check',
    doneMessage: `Added a check ${before}.`,
    restorePoint: false,
    hook: { name: request.name, create: hookScript(request.name, command) },
    state,
  });
}

export function planToggleHook(request: { name: string; enabled: boolean }, { state, hooks, hookContent }: PlanContext): Planned {
  const hook = hooks?.items.find(({ name }) => name === request.name);
  if (!hooks || !hook) return refuse('That check doesn’t exist anymore.');
  if (hooks.shared) return refuse(`This project keeps its checks in “${hooks.folder}”.`, SHARED);
  if (hook.lfs && !request.enabled) {
    return refuse('Git LFS needs this one.', 'Without it, large files would be missing on the server.');
  }
  if (hook.enabled === request.enabled) return refuse(`This check is already ${hook.enabled ? 'on' : 'off'}.`);
  return accept({
    title: request.enabled ? 'Turn on a check' : 'Turn off a check',
    summary: request.enabled
      ? `Git runs “${hook.name}” again in this repository.`
      : `Git stops running “${hook.name}” in this repository. The file stays, with another name.`,
    steps: [],
    ...(request.enabled && hookContent ? { content: hookContent } : {}),
    // Re-enabling an existing hook arms its shell script, so confirm and preview it first.
    risk: request.enabled ? 'caution' : 'routine',
    undo: { available: false, note: 'You can change this again at any time.' },
    confirmLabel: request.enabled ? 'Turn on' : 'Turn off',
    doneMessage: `Turned ${request.enabled ? 'on' : 'off'} ${hook.name}.`,
    restorePoint: false,
    hook: { name: hook.name, enabled: request.enabled },
    state,
  });
}
