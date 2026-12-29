import { createHash } from 'node:crypto';
import { branchNameConflict, branchNameProblem, namesClash } from '../../shared/branchName';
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
  if (onRemote && remote!.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so GitPlex won’t push to it.`);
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

/** The tag to rename, read directly, because tags of folders and files aren’t in the list of the views. */
export interface TagFacts {
  /** The tag itself: a tag object when it has a message, and else what it names. */
  oid: string;
  /** The tag object, or null for a tag that’s only a name. */
  object: Buffer | null;
  /** The names of all tags, this one among them. */
  names: string[];
}

const SIGNATURE = /^-----BEGIN (?:PGP SIGNATURE|PGP MESSAGE|SSH SIGNATURE|SIGNED MESSAGE)-----\r?$/gm;

/**
 * Writes a tag object again under another name. Everything else stays byte for byte, except a signature, which
 * covers the name and would no longer fit.
 */
export function renamedTag(object: Buffer, name: string): { object: Buffer; signed: boolean; tagger: boolean } {
  // Latin1 keeps every byte as it is, whatever the encoding of the message.
  const text = object.toString('latin1');
  const split = text.indexOf('\n\n');
  const header = split < 0 ? text : text.slice(0, split + 1);
  let body = split < 0 ? '' : text.slice(split + 1);
  const signature = [...body.matchAll(SIGNATURE)].at(-1);
  if (signature) body = body.slice(0, signature.index);
  const plain = header.replace(/^gpgsig[^\n]*\n(?: [^\n]*\n)*/gm, '');
  const renamed = plain.replace(/^tag [^\n]*$/m, () => `tag ${Buffer.from(name).toString('latin1')}`);
  return { object: Buffer.from(renamed + body, 'latin1'), signed: Boolean(signature) || plain !== header, tagger: /^tagger /m.test(renamed) };
}

function objectId(object: Buffer, length: number): string {
  return createHash(length === 64 ? 'sha256' : 'sha1')
    .update(`tag ${object.length}\0`)
    .update(object)
    .digest('hex');
}

export function planRenameTag({ tag, to, onRemote = false }: Request<'renameTag'>, { state, tagFacts }: PlanContext): Planned {
  if (tag.startsWith('-')) return refuse(`The tag name “${tag}” starts with a dash.`);
  if (!tagFacts) return refuse(`There’s no tag named “${tag}”.`);
  if (to === tag) return refuse('Choose another name.');
  const problem =
    branchNameProblem(to, 'tag') ??
    branchNameConflict(
      to,
      tagFacts.names.filter((name) => name !== tag),
      'tag',
    );
  if (problem) return refuse(problem);
  const remote = defaultRemote(state);
  if (onRemote && !remote) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  if (onRemote && remote!.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so GitPlex won’t push to it.`);
  // One of the two has to go before the other can be there.
  const clash = namesClash(tag, to);
  if (clash && onRemote) {
    return refuse(
      'A remote may not be able to hold these two names at once.',
      'Rename it only on this computer, or choose a name that differs in more than upper and lower case or a slash.',
    );
  }

  const { oid, object } = tagFacts;
  const rebuilt = object ? renamedTag(object, to) : null;
  const next = rebuilt ? objectId(rebuilt.object, oid.length) : oid;
  const create = step(
    ['update-ref', `refs/tags/${to}`, next, '0'.repeat(oid.length)],
    'Creates the new name, unless something else took it meanwhile.',
  );
  const remove = step(['update-ref', '-d', `refs/tags/${tag}`, oid], 'Removes the old name, unless the tag moved meanwhile.');
  return accept({
    title: 'Rename a tag',
    summary: `Renames “${tag}” to “${to}”. It still marks the same version.${
      object ? ' The message, the person who made the tag and the date stay.' : ''
    }${onRemote ? ` The same happens on “${remote}”.` : ''}`,
    steps: [
      ...(rebuilt
        ? [
            step(
              ['hash-object', '-t', 'tag', '-w', '--stdin', ...(rebuilt.tagger ? [] : ['--literally'])],
              'Writes the tag again under the new name, which Git stores inside it.',
            ),
          ]
        : []),
      // Before anything changes here, so that nothing does when the remote doesn’t agree.
      ...(onRemote
        ? [
            step(
              ['push', '--atomic', `--force-with-lease=refs/tags/${tag}:${oid}`, remote!, `${next}:refs/tags/${to}`, `:refs/tags/${tag}`],
              'Gives the tag its new name on the remote, only if it’s still the same there.',
            ),
          ]
        : []),
      ...(clash ? [remove, create] : [create, remove]),
    ],
    ...(rebuilt ? { input: rebuilt.object } : {}),
    risk: onRemote ? 'danger' : rebuilt?.signed ? 'caution' : 'safe',
    warnings: [
      ...(rebuilt?.signed ? ['This tag is signed. The signature covers the old name, so the new tag won’t be signed.'] : []),
      ...(onRemote ? [`Others who already got “${tag}” keep it, until they delete it themselves.`] : []),
      ...(remote && !onRemote ? [`If the tag is also on “${remote}”, the old name stays there, and comes back when you fetch.`] : []),
    ],
    undo: onRemote
      ? { available: true, note: `Undo gives the tag its old name back on this computer only. “${remote}” keeps the new name.` }
      : UNDO_YES,
    confirmLabel: 'Rename tag',
    label: `Rename tag ${tag} to ${to}`,
    doneMessage: onRemote ? `Renamed ${tag} to ${to} here and on ${remote}.` : `Renamed ${tag} to ${to}.`,
    state,
  });
}

export function planPushAllTags({ state }: PlanContext): Planned {
  const tags = tagNames(state);
  if (tags.length === 0) return refuse('There are no tags yet.');
  const remote = defaultRemote(state);
  if (!remote) return refuse(NO_REMOTE.problem, NO_REMOTE.suggestion);
  if (remote.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so GitPlex won’t push to it.`);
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
  if (remote.startsWith('-')) return refuse(`The remote name “${remote}” starts with a dash, so GitPlex won’t push to it.`);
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
