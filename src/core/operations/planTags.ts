import { branchNameConflict, branchNameProblem } from '../../shared/branchName';
import type { OperationRequest, RepoState } from '../../shared/types';
import { isObjectId } from '../git/repository';
import { findRef, type PlanContext } from './context';
import { accept, countCommits, defaultRemote, NO_REMOTE, type Planned, refuse, shorten, step, UNDO_YES } from './planning';

/** Tags: names for versions, which stay where they are when you add commits. */

type Request<T extends OperationRequest['type']> = Extract<OperationRequest, { type: T }>;

const UNDO_NO_PUSH = {
  available: false,
  note: 'Undo can’t take back a push, because other people may already have it. You can delete tags on the remote.',
};

const tagNames = (state: RepoState) => state.refs.filter((ref) => ref.kind === 'tag').map((ref) => ref.name);

export function planCreateTag(request: Request<'createTag'>, { state, target, signsTags }: PlanContext): Planned {
  const { name, commit } = request;
  const problem = branchNameProblem(name, 'tag') ?? branchNameConflict(name, tagNames(state), 'tag');
  if (problem) return refuse(problem);
  if (!isObjectId(commit) || !target) return refuse('That commit wasn’t found.');
  const message = request.message.trim();
  const details = [
    '--annotate',
    // Otherwise Git leaves out lines such as “#12 is fixed”.
    ...(/^#/m.test(message) ? ['--cleanup=whitespace'] : []),
    '--message',
    message,
  ];
  // Signing needs a message, so with that setting Git would refuse a tag without one.
  const plain = signsTags ? ['--no-sign'] : [];
  return accept({
    title: 'Tag a commit',
    summary: `Gives “${shorten(target.subject)}” the name “${name}”, so that you can find this version again. Unlike a branch, a tag stays where it is.`,
    steps: [
      step(
        ['tag', ...(message ? details : plain), name, commit],
        message ? 'Creates the tag, with your message, your name and the date.' : 'Creates the tag.',
      ),
    ],
    risk: 'safe',
    warnings: findRef(state, 'local', name) ? [`There’s also a branch named “${name}”, which is easy to mix up.`] : [],
    undo: UNDO_YES,
    confirmLabel: 'Create tag',
    label: `Tag “${shorten(target.subject)}” as ${name}`,
    doneMessage: state.remotes.length > 0 ? `Created ${name}. To share it, push it from Tags in the sidebar.` : `Created ${name}.`,
    state,
  });
}

export function planDeleteTag({ tag, onRemote = false }: Request<'deleteTag'>, { state, orphans }: PlanContext): Planned {
  if (tag.startsWith('-')) return refuse(`The tag name “${tag}” starts with a dash.`);
  if (!findRef(state, 'tag', tag)) return refuse(`There’s no tag named “${tag}”.`);
  const remote = defaultRemote(state);
  if (onRemote && !remote) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  if (onRemote && remote!.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so Git UI won’t push to it.`);
  const losesCommits = orphans.total > 0;
  return accept({
    title: 'Delete a tag',
    summary: `Deletes “${tag}”${onRemote ? ` here and on “${remote}”` : ''}. ${
      losesCommits ? `${countCommits(orphans.total)} can only be found through it.` : 'The commit it names stays.'
    }`,
    steps: [
      // First, so that nothing changes here when the remote doesn’t agree.
      ...(onRemote ? [step(['push', remote!, '--delete', `refs/tags/${tag}`], 'Deletes the tag on the remote.')] : []),
      step(['tag', '--delete', tag], 'Deletes the tag on this computer.'),
    ],
    risk: losesCommits || onRemote ? 'danger' : 'safe',
    warnings:
      remote && !onRemote ? [`If the tag is also on “${remote}”, it comes back when you fetch.`] : [],
    ...(losesCommits ? { commits: { heading: 'Commits only this tag holds', ...orphans } } : {}),
    undo: onRemote
      ? { available: true, note: 'Undo brings the tag back on this computer. Then push it again to share it.' }
      : UNDO_YES,
    confirmLabel: 'Delete tag',
    label: `Delete tag ${tag}`,
    doneMessage: onRemote ? `Deleted ${tag} here and on ${remote}.` : `Deleted ${tag}.`,
    state,
  });
}

export function planPushAllTags({ state }: PlanContext): Planned {
  const tags = tagNames(state);
  if (tags.length === 0) return refuse('There are no tags yet.');
  const remote = defaultRemote(state);
  if (!remote) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  if (remote.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so Git UI won’t push to it.`);
  return accept({
    title: 'Push all tags',
    summary: `Uploads every tag that “${remote}” doesn’t have yet, together with the commits they need. Tags that are already there stay as they are.`,
    steps: [step(['push', remote, '--tags'], 'Uploads the tags. Your branches stay as they are.')],
    risk: 'safe',
    files: { heading: 'Your tags', paths: tags },
    undo: UNDO_NO_PUSH,
    confirmLabel: tags.length === 1 ? 'Push 1 tag' : `Push ${tags.length} tags`,
    doneMessage: `All your tags are on ${remote} now.`,
    restorePoint: false,
    state,
  });
}

/** Tag names that a push couldn’t replace on the remote, from what Git printed. */
export function rejectedTags(output: string): string[] {
  return [...output.matchAll(/^ ! \[rejected\]\s+(\S+) -> /gm)].map((match) => match[1]!);
}

export function planPushTag({ tag }: Request<'pushTag'>, { state }: PlanContext): Planned {
  if (tag.startsWith('-')) return refuse(`The tag name “${tag}” starts with a dash.`);
  if (!findRef(state, 'tag', tag)) return refuse(`There’s no tag named “${tag}”.`);
  const remote = defaultRemote(state);
  if (!remote) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  if (remote.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so Git UI won’t push to it.`);
  return accept({
    title: 'Push a tag',
    summary: `Uploads “${tag}” to “${remote}”, together with the commits it needs.`,
    // The full name, because a branch can have the same short one.
    steps: [step(['push', remote, `refs/tags/${tag}`], 'Uploads the tag. Your branches stay as they are.')],
    risk: 'safe',
    undo: UNDO_NO_PUSH,
    confirmLabel: 'Push tag',
    doneMessage: `Pushed ${tag} to ${remote}.`,
    restorePoint: false,
    state,
  });
}
