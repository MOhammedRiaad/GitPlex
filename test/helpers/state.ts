import { emptyContext, type PlanContext } from '../../src/core/operations/context';
import type { CommitSummary, Ref, RepoState } from '../../src/shared/types';

export const OID = (digit: string) => digit.repeat(40);

export function commit(overrides: Partial<CommitSummary> = {}): CommitSummary {
  return {
    oid: OID('a'),
    parents: [OID('b')],
    author: 'Ada',
    email: 'ada@example.com',
    date: 1_700_000_000,
    subject: 'Add login',
    ...overrides,
  };
}

export function local(name: string, overrides: Partial<Ref> = {}): Ref {
  return { kind: 'local', name, fullName: `refs/heads/${name}`, oid: OID('a'), ...overrides };
}

export function remote(name: string, overrides: Partial<Ref> = {}): Ref {
  return { kind: 'remote', name, fullName: `refs/remotes/${name}`, oid: OID('a'), ...overrides };
}

export function tag(name: string): Ref {
  return { kind: 'tag', name, fullName: `refs/tags/${name}`, oid: OID('a') };
}

/** On main, linked to origin/main, with nothing changed. */
export function repoState(overrides: Partial<RepoState> = {}): RepoState {
  return {
    root: '/project',
    name: 'project',
    head: {
      branch: 'main',
      oid: OID('a'),
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      upstreamGone: false,
    },
    staged: [],
    unstaged: [],
    conflicted: [],
    refs: [local('main', { isHead: true, upstream: 'origin/main' }), local('feature'), remote('origin/main')],
    remotes: ['origin'],
    inProgress: null,
    sides: null,
    stashes: [],
    bisect: null,
    worktrees: [],
    sparse: false,
    shallow: false,
    kept: [],
    missingSubmodules: [],
    undo: null,
    redo: null,
    ...overrides,
  };
}

export function context(state: Partial<RepoState> = {}, facts: Partial<PlanContext> = {}): PlanContext {
  return { ...emptyContext(repoState(state)), ...facts };
}
