import { useEffect } from 'react';
import type { CommitSummary, FinishedBranch, FinishedBranches, Identity, OperationRequest } from '../../../src/shared/types';
import { plural, timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { ChoiceList } from './ChoiceList';

type Form<T extends OperationRequest['type']> = {
  operation: Extract<OperationRequest, { type: T }>;
  /** `silent` is for what the form fills in by itself. */
  onChange: (operation: OperationRequest, silent?: boolean) => void;
};

const ORDER: readonly FinishedBranch['reason'][] = ['merged', 'gone', 'same'];

function explain({ reason, date }: FinishedBranch, main: string): string {
  const age = `last commit ${timeAgo(date)}`;
  return {
    merged: `merged into ${main}, ${age}`,
    gone: `deleted on the remote, but not all of it is in ${main}, ${age}`,
    same: `same as ${main}, so it may be new`,
  }[reason];
}

/** Branches that look finished. The ones that are safe to delete start out ticked. */
export function CleanUpForm({ operation, onChange }: Form<'deleteBranches'>) {
  const client = useClient();
  const { value, error } = useLoaded<FinishedBranches>(() => client.request('getFinishedBranches', {}));
  useEffect(() => {
    const merged = value?.branches.filter(({ reason }) => reason === 'merged').map(({ name }) => name) ?? [];
    if (merged.length > 0 && operation.branches.length === 0) onChange({ ...operation, branches: merged }, true);
    // Only when the answer arrives. Later, an empty choice is one the user made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  if (error) return <p role="alert" className="hint">{error}</p>;
  if (!value) return <p role="status" className="hint">Looking for finished branches…</p>;
  const main = value.main ?? 'the main branch';
  const items = [...value.branches]
    .sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) || a.date - b.date)
    .map((branch) => ({ id: branch.name, name: branch.name, detail: explain(branch, main) }));
  return (
    <>
      {items.length === 0 ? (
        <p>No branch looks finished.</p>
      ) : (
        <ChoiceList
          label="Branches to delete"
          items={items}
          chosen={operation.branches}
          onChange={(branches) => onChange({ ...operation, branches })}
        />
      )}
      {value.others > 0 && (
        <p className="hint">
          {plural(value.others, 'other branch', 'other branches')} {value.others === 1 ? 'isn’t' : 'aren’t'} listed, because{' '}
          {value.others === 1 ? 'it has' : 'they have'} commits that aren’t in {main} yet.
        </p>
      )}
    </>
  );
}

/** Commits from another version, newest first. Merges can’t be copied together with others. */
export function CopyForm({ operation, onChange, commits, more }: Form<'copyCommits'> & { commits: readonly CommitSummary[]; more: number }) {
  const single = commits.filter(({ parents }) => parents.length < 2);
  const merges = commits.length - single.length;
  return (
    <>
      {single.length > 0 && (
        <ChoiceList
          label="Commits to copy"
          items={single.map(({ oid, subject, author, date }) => ({ id: oid, name: subject || '(no message)', detail: `${author}, ${timeAgo(date)}` }))}
          chosen={operation.commits}
          onChange={(chosen) => onChange({ ...operation, commits: chosen })}
        />
      )}
      {merges > 0 && <p className="hint">{plural(merges, 'merge')} left out. Copy a merge on its own from the graph.</p>}
      {more > 0 && <p className="hint">Only the newest commits are listed. {plural(more, 'older one')} not shown.</p>}
    </>
  );
}

/** A commit and everything after it, to leave out what should stay. */
export function RevertForm({ operation, onChange, commits }: Form<'revertCommits'> & { commits: readonly CommitSummary[] }) {
  return (
    <ChoiceList
      label="Commits to revert"
      items={commits.map(({ oid, subject, author, date, parents }) => ({
        id: oid,
        name: subject || '(no message)',
        detail: `${parents.length > 1 ? 'merge, ' : ''}${author}, ${timeAgo(date)}`,
      }))}
      chosen={operation.commits}
      onChange={(chosen) => onChange({ ...operation, commits: chosen })}
    />
  );
}

/** Starts with your own name and address, because they’re usually what’s missing in the commit. */
export function AuthorForm({
  operation,
  onChange,
  commits,
  field,
}: Form<'changeAuthor'> & {
  /** The commit and the newer ones. */
  commits: readonly CommitSummary[];
  field: (label: string, value: string, onChange: (value: string) => void) => React.ReactNode;
}) {
  const client = useClient();
  const { value, error } = useLoaded<Identity>(() => client.request('getIdentity', {}));
  const commit = commits.find(({ oid }) => oid === operation.commit);
  useEffect(() => {
    if ((!value && error === null) || operation.name || operation.email) return;
    onChange({ ...operation, name: value?.name ?? commit?.author ?? '', email: value?.email ?? commit?.email ?? '' }, true);
    // Only when the answer arrives. Later, an empty field is one the user made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, error]);
  const others = commits.filter(({ oid, author, email }) => oid !== operation.commit && author === commit?.author && email === commit.email).length;
  return (
    <>
      {commit && (
        <p className="hint">
          Now from {commit.author} &lt;{commit.email}&gt;
        </p>
      )}
      {field('Name', operation.name, (name) => onChange({ ...operation, name }))}
      {field('Email', operation.email, (email) => onChange({ ...operation, email }))}
      {others > 0 && (
        <label className="checkbox">
          <input type="checkbox" checked={operation.newer} onChange={(event) => onChange({ ...operation, newer: event.target.checked })} />
          Also change {plural(others, 'newer commit')} from the same person
        </label>
      )}
    </>
  );
}
