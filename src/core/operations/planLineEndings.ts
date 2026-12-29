import { ATTRIBUTES, withFirstLine } from '../git/attributes';
import type { PlanContext } from './context';
import { accept, countFiles, type Planned, refuse, step, UNDO_YES } from './planning';

const RULE = '* text=auto';

/** Windows ends lines with two characters and other systems with one. Mixed up, every line looks changed. */
export function planFixLineEndings({ state, lineEndings, gitVersion }: PlanContext): Planned {
  if (!state.head.oid || !lineEndings) return refuse('There are no commits yet.');
  const { affected, content, unusable, rule, strict } = lineEndings;
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  if (state.staged.length > 0) return refuse('You have staged changes.', 'Commit, stash or unstage them first, so that they don’t get mixed.');
  // Files where only the line endings are different are what this is for.
  const edited = new Set(lineEndings.edited);
  const changed = state.unstaged.filter(({ kind, path }) => kind !== 'untracked' && (kind !== 'modified' || edited.has(path)));
  if (changed.length > 0) {
    return refuse(`You have other changes in ${changed.length === 1 ? `“${changed[0]!.path}”` : countFiles(changed)}.`, 'Commit or stash them first, so that they don’t get mixed.');
  }
  if (state.sparse) return refuse('Some folders of the project aren’t on your disk.', 'Show all folders under Project setup first.');
  if (rule === 'binary') return refuse(`The file ${ATTRIBUTES} tells Git to leave all line endings alone.`, 'Take the line that starts with “*” out of it first.');
  const isNew = state.unstaged.some(({ path }) => path === ATTRIBUTES);
  if (affected.length === 0 && rule && !isNew && state.unstaged.every(({ kind }) => kind === 'untracked')) {
    return refuse('Every text file already has the same line endings.');
  }
  if (!rule && unusable) return refuse(`GitPlex can’t add a line to the file ${ATTRIBUTES}.`, 'It’s a link, or in an encoding that Git can’t read. Fix that first.');

  const setting = strict ? ['-c', 'core.safecrlf=false'] : [];
  return accept({
    title: 'Fix line endings',
    summary: [
      'Windows ends each line with other characters than Mac and Linux, so Git can show every line of a file as changed.',
      `This stores all text files the same way${affected.length > 0 ? `, which changes ${countFiles(affected)}` : ''}.`,
      rule ? '' : `The line “${RULE}” in ${ATTRIBUTES} keeps it that way for everyone.`,
      'Your next commit has the result.',
    ].filter(Boolean).join(' '),
    steps: [
      ...(rule && !isNew ? [] : [step([...setting, 'add', '--', ATTRIBUTES], 'Stages the file with the rule.')]),
      step([...setting, 'add', '--renormalize', '.'], 'Stages every text file again, with the same line endings. The text in them stays as it is.'),
    ],
    ...(rule ? {} : { writes: { path: ATTRIBUTES, content: withFirstLine(content, RULE) } }),
    risk: affected.length > 0 ? 'caution' : 'safe',
    warnings: affected.length > 0
      ? ['Branches with other work on these files get conflicts later. It’s best to do this when little is open, and to commit it on its own.']
      : [],
    ...(affected.length > 0 ? { files: { heading: 'Files that change', paths: affected } } : {}),
    undo: UNDO_YES,
    seal: `${content?.toString('base64') ?? ''} ${gitVersion.join('.')}`,
    confirmLabel: 'Fix line endings',
    doneMessage: affected.length > 0 || !rule ? 'Fixed the line endings. Commit that now, on its own.' : 'Fixed the line endings.',
    state,
  });
}
