import { createHash } from 'node:crypto';
import { ignoreChoices } from '../../shared/ignoreChoices';
import type { OperationRequest } from '../../shared/types';
import { withLine } from '../git/ignoring';
import type { PlanContext } from './context';
import { accept, countFiles, outsideFlag, type Planned, refuse, step, UNDO_YES, withPaths } from './planning';

/** Tells Git to leave files alone, and stops tracking them if it already does. */
export function planIgnore(request: Extract<OperationRequest, { type: 'ignore' }>, context: PlanContext): Planned {
  const { state, ignoring: facts } = context;
  const { path, pattern, shared } = request;
  const choice = ignoreChoices(path).find((candidate) => candidate.pattern === pattern);
  if (!facts) return refuse('That file wasn’t found.');
  if (!choice) return refuse('A list of ignored files can’t hold this name.', 'Rename the file first.');
  const name = path.replace(/\/$/, '');
  if (facts.nested) return refuse(`“${name}” belongs to a repository of its own.`, 'Open its folder to ignore files there.');
  if (choice.matches('.gitignore') || choice.matches('.gitmodules') || choice.matches('.gitattributes')) {
    return refuse('Git needs that file itself.', 'It’s part of the project, so commit it.');
  }
  const { tracked, content, hasRule } = facts;
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve them first.');
  if (tracked.length === 0 && hasRule) return refuse(`Git already ignores “${name}”.`);
  if (tracked.length > 0 && !shared) {
    return refuse(
      `“${name}” is already part of the project, so a rule only for this computer has no effect.`,
      'Ignore it for everyone instead.',
    );
  }
  const list = shared ? '.gitignore' : 'the list for this computer';
  const subjectList = shared ? 'The file .gitignore' : 'The list for this computer';
  if (!hasRule && facts.unusable === 'link') return refuse(`${subjectList} is a link or a folder, which Git doesn’t read.`, 'Replace it with a normal file first.');
  if (!hasRule && facts.unusable === 'too-large') return refuse(`${subjectList} is too large to update safely.`);
  if (!hasRule && facts.unusable === 'encoding') return refuse(`Git can’t read ${list}, because it’s saved as UTF-16.`, 'Open it and save it as UTF-8 first.');
  if (tracked.length > 0 && !hasRule && state.unstaged.some((file) => file.path === '.gitignore')) {
    return refuse('The file .gitignore has changes that aren’t staged.', 'Stage or discard them first, so that they don’t get mixed.');
  }

  const isNew = (file: string) => state.unstaged.some((change) => change.path === file && change.kind === 'untracked');
  const hidden = state.unstaged.filter((file) => isNew(file.path) && choice.matches(file.path)).map((file) => file.path);
  const others = facts.all.filter((file) => choice.matches(file) && !tracked.includes(file));
  const committed = tracked.filter((file) => !state.staged.some((change) => change.path === file && change.kind === 'added'));
  const it = tracked.length === 1 ? 'it' : 'them';
  // Git asks to be sure when neither the last commit nor the file on disk has the staged version.
  const twice = tracked.some((file) => [state.staged, state.unstaged].every((changes) => changes.some((change) => change.path === file)));
  const writes = hasRule ? undefined : { path: facts.file, content: withLine(content, pattern) };
  const line = `“${pattern}”`;
  const seal = content ? createHash('sha256').update(content).digest('hex').slice(0, 16) : 'missing';
  return accept({
    title: tracked.length > 0 ? 'Stop tracking and ignore' : 'Ignore files',
    summary: [
      writes ? `Adds the line ${line} to ${list}, so that Git leaves ${tracked.length + hidden.length === 1 ? 'this file' : 'these files'} alone.` : '',
      tracked.length > 0
        ? `${committed.length > 0 ? 'Takes' : 'Unstages'} ${tracked.length === 1 ? 'the file' : countFiles(tracked)}${committed.length > 0 ? ' out of the project with your next commit' : ''}. ${tracked.length === 1 ? 'It stays' : 'They stay'} on your disk.`
        : shared
          ? 'Nothing gets deleted. Commit .gitignore to share this with others.'
          : 'Nothing gets deleted, and nobody else gets this rule.',
    ].filter(Boolean).join(' '),
    steps:
      tracked.length === 0
        ? []
        : [
            ...(writes ? [step(['add', ...outsideFlag(context), '--', '.gitignore'], 'Stages the new rule.')] : []),
            ...(path.endsWith('/')
              ? [step(['rm', '--cached', '--quiet', '-r', ...(twice ? ['--force'] : []), ...outsideFlag(context), '--', name], 'Stops tracking the folder, but leaves its files on your disk.')]
              : withPaths(['rm', '--cached', '--quiet', ...(twice ? ['--force'] : []), ...outsideFlag(context), '--'], tracked, `Stops tracking ${it}, but leaves ${it} on your disk.`)),
          ],
    ...(writes ? { writes } : {}),
    staysOnDisk: tracked,
    // Never copy newly ignored untracked files (such as .env or credentials) into .git/objects.
    skipCapture: tracked.length === 0 ? hidden : [],
    risk: committed.length > 0 ? 'caution' : 'safe',
    warnings: [
      ...(committed.length > 0
        ? [
            `When others get that commit, Git deletes their copy of ${committed.length === 1 ? 'this file' : 'these files'}.`,
            `Earlier commits still have ${committed.length === 1 ? 'it' : 'them'}. If there’s a password in ${committed.length === 1 ? 'it' : 'them'}, change that password.`,
          ]
        : []),
      ...(others.length > 0 && writes
        ? [`${countFiles(others)} that ${others.length === 1 ? 'fits' : 'fit'} this rule ${others.length === 1 ? 'stays' : 'stay'} in the project, because Git already tracks ${others.length === 1 ? 'it' : 'them'}.`]
        : []),
    ],
    ...(tracked.length > 0
      ? { files: { heading: 'Files to stop tracking', paths: tracked } }
      : hidden.length > 0
        ? { files: { heading: 'New files that Git ignores then', paths: hidden } }
        : {}),
    undo: shared ? UNDO_YES : { available: false, note: `To take this back, delete the line in the file ${facts.file}.` },
    confirmLabel: tracked.length > 0 ? 'Stop tracking' : 'Ignore',
    label: tracked.length > 0 ? `Stop tracking ${name}` : `Ignore ${pattern}`,
    doneMessage: tracked.length > 0 ? `Git doesn’t track ${name} anymore.` : `Git ignores ${pattern} now.`,
    restorePoint: shared,
    seal,
    state,
  });
}
