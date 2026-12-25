import { ignoreChoices } from '../../shared/ignoreChoices';
import type { OperationRequest } from '../../shared/types';
import { withLine } from '../git/ignoring';
import { rebuildCommands } from '../git/pastFile';
import { versionAtLeast } from '../git/parsers';
import type { PlanContext } from './context';
import { openElsewhere } from './planWorktrees';
import { accept, countCommits, type Planned, refuse, step, UNDO_YES } from './planning';

/** People type these, or paste them from a terminal. */
export function cleanPath(path: string): string {
  return path.trim().replaceAll('\\', '/').replace(/^(?:\.\/+)+/, '').replace(/\/+$/, '');
}

export function pathProblem(path: string): string | null {
  if (!path) return 'Enter the name of a file or folder.';
  if (/[\r\n\0]/.test(path)) return 'That isn’t the name of a file.';
  const parts = path.split('/');
  if (/^[a-z]:|^\//i.test(path) || parts.includes('..') || parts.includes('.') || parts.includes('')) {
    return 'Enter where it is from the top of the project, such as config/secret.env.';
  }
  return parts[0]!.toLowerCase() === '.git' ? 'Git doesn’t keep that folder in the history.' : null;
}

/** Takes a file out of every commit on every branch, such as one with a password in it. */
export function planRemoveFromHistory(request: Extract<OperationRequest, { type: 'removeFromHistory' }>, context: PlanContext): Planned {
  const { state, past, cutOff, ignoring, gitVersion } = context;
  const path = cleanPath(request.path);
  const problem = pathProblem(path);
  if (problem) return refuse(problem);
  if (!state.head.oid || !past) return refuse('There are no commits yet.');
  if (state.conflicted.length > 0) return refuse('Some files still have conflicts.', 'Resolve and stage them first.');
  const { rebuild, changes, folder, otherNames, published, tracked } = past;
  const { commits, tips } = rebuild;
  if (commits.length === 0) {
    return published
      ? refuse(`Only branches on the remote have “${path}” in their history.`, 'Switch to one of them first. Then it’s on your computer too.')
      : refuse(`No commit has “${path}”.`, 'Enter the name exactly as it was, with its folders. Upper and lower case count.');
  }
  if (commits.some(({ oid }) => cutOff.has(oid))) {
    return refuse('Older commits aren’t on this computer, and they may have the file too.', 'Get the full history first. There’s a link for that above the commit graph.');
  }
  for (const { name } of tips) {
    const other = name.startsWith('refs/heads/') ? openElsewhere(state, name.slice('refs/heads/'.length)) : null;
    if (other) return refuse(`“${other.branch}” has it too, and is open in the folder “${other.name}”.`, 'Remove that folder first. The branch stays.');
  }

  const pattern = request.ignore ? ignoreChoices(folder ? `${path}/` : path)[0]?.pattern : undefined;
  const rule = pattern && ignoring && !ignoring.hasRule ? pattern : null;
  if (rule && ignoring!.unusable) return refuse('Git UI can’t add a line to the file .gitignore.', 'Leave out the rule to ignore it, or fix that file first.');

  const what = folder ? 'folder' : 'file';
  const [branches, tags] = ['refs/heads/', 'refs/tags/'].map((kind) => tips.flatMap(({ name }) => (name.startsWith(kind) ? [name.slice(kind.length)] : [])));
  const { build, untrack, move } = rebuildCommands({ supports: (major, minor) => versionAtLeast(gitVersion, major, minor) });
  const count = countCommits(commits.length);
  return accept({
    title: `Remove a ${what} from the history`,
    summary: [
      `Makes it look as if “${path}” had never been in the project.`,
      `Git builds ${count} again without it, on every branch that has it. They get new IDs.`,
      tracked.length > 0 ? `Your copy of the ${what} stays on your disk, but Git stops tracking it.` : '',
      rule ? `Git also ignores it from now on, with the line “${rule}” in .gitignore.` : '',
    ].filter(Boolean).join(' '),
    steps: [
      step(build, `Builds the commits again, from the first one with the ${what}. Messages, authors and dates stay, but signatures don’t. If you know git filter-repo, this does the same.`),
      ...(tracked.length > 0 ? [step(untrack, `Stops tracking the ${what}, but leaves it on your disk.`)] : []),
      step(move, 'Moves your branches and tags to the new commits, all at once.'),
    ],
    rebuild,
    ...(rule ? { writes: { path: ignoring!.file, content: withLine(ignoring!.content, rule) } } : {}),
    staysOnDisk: tracked,
    risk: 'danger',
    warnings: [
      published
        ? `A remote has this ${what} too, so other people may have it. If there’s a password in it, change that password first. Afterwards, force push each branch, and ask everyone to get the project again.`
        : `If there’s a password in it and anyone else could see it, change that password too.`,
      ...(published && tags!.length > 0 ? ['Tags on the remote stay as they are. Delete them there, then push yours again.'] : []),
      ...(otherNames.length > 0
        ? [`It was also called ${otherNames.slice(0, 5).map((name) => `“${name}”`).join(', ')}. That stays in the history, so remove it afterwards if you need to.`]
        : []),
      `So that you can undo this, Git UI keeps the old commits on this computer. They don’t get pushed.`,
      ...(tracked.length > 0 && !rule && !ignoring?.hasRule ? [`Afterwards the ${what} counts as new. Don’t commit it again by accident.`] : []),
    ],
    commits: { heading: `Commits that change the ${what}`, ...context.outgoing },
    files: { heading: 'Branches and tags that change', paths: [...(branches!.length > 0 ? branches! : state.head.branch ? [] : ['the commit you’re at']), ...tags!.map((name) => `${name} (tag)`)] },
    undo: UNDO_YES,
    seal: `${changes.length} ${tips.map(({ oid }) => oid).join(' ')} ${ignoring?.content?.length ?? ''}`,
    confirmLabel: 'Remove from history',
    label: `Remove ${path} from the history`,
    doneMessage: `Removed ${path} from ${count}.${published ? ' The remote still has it until you force push.' : ''}`,
    state,
  });
}
