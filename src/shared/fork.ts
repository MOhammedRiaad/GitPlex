import type { Ref, RepoState } from './types';

/** A fork has two remotes: your copy, and the project it was made from. */
export interface ForkChoice {
  /** The remote of the original project. */
  from: string;
  /** The branch that follows it. */
  branch: string;
}

export const MAIN_NAMES = ['main', 'master', 'trunk', 'develop'];

/** What’s most likely meant, or null when there’s only one remote, or no branch to update. */
export function forkChoice({ remotes, refs, head }: Pick<RepoState, 'remotes' | 'refs' | 'head'>): ForkChoice | null {
  if (remotes.length < 2) return null;
  const own = remotes.includes('origin') ? 'origin' : remotes.find((name) => name !== 'upstream')!;
  const from = remotes.includes('upstream') && own !== 'upstream' ? 'upstream' : remotes.find((name) => name !== own)!;
  const locals = refs.filter((ref) => ref.kind === 'local');
  const shared = (name: string) => refs.some((ref) => ref.kind === 'remote' && ref.name === `${from}/${name}`);
  const branch =
    MAIN_NAMES.find((name) => locals.some((ref) => ref.name === name) && shared(name)) ??
    MAIN_NAMES.find((name) => locals.some((ref) => ref.name === name)) ??
    head.branch;
  return branch ? { from, branch } : null;
}

/** The remote with your own copy: where the branch goes now, or else the usual one. */
export function forkTarget(remotes: readonly string[], from: string, branch: Ref | undefined): string | null {
  const own = remotes.filter((name) => name !== from);
  return own.find((name) => branch?.upstream?.startsWith(`${name}/`)) ?? (own.includes('origin') ? 'origin' : (own[0] ?? null));
}
