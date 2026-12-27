import { useId, useState } from 'react';
import type { Activity as Counted, ActivityPeriod, RepoState } from '../../../src/shared/types';
import { plural, splitPath } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { useOperations } from '../lib/operations';
import { Icon } from './Icon';

const PERIODS: readonly (readonly [ActivityPeriod, string, string])[] = [
  ['30d', 'Last 30 days', 'in the last 30 days'],
  ['90d', 'Last 90 days', 'in the last 90 days'],
  ['year', 'Last year', 'in the last year'],
  ['all', 'Everything', 'so far'],
];

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });

/** A tab that says what happened in the project over a while. It counts, and doesn’t compare anybody. */
export function Activity({ repo }: { repo: RepoState }) {
  const client = useClient();
  const id = useId();
  const [period, setPeriod] = useState<ActivityPeriod>('90d');
  const [chosen, setChosen] = useState('');
  // A branch that’s gone falls back to what’s checked out.
  const branch = repo.refs.find((ref) => ref.fullName === chosen && (ref.kind === 'local' || ref.kind === 'remote'));
  const ref = branch?.fullName ?? null;
  const tip = branch ? branch.oid : repo.head.oid;
  const key = `${period} ${ref} ${tip}`;
  const { value, error } = useLoaded(async () => ({ key, counted: await client.request('getActivity', { period, ref }) }), key);
  const current = value?.key === key ? value.counted : null;

  return (
    <main className="compare-view activity-view">
      <header className="compare-header">
        <h1>
          <Icon name="code:graph" />
          Project activity
        </h1>
        <div className="compare-choice">
          <div className="field">
            <label htmlFor={`${id}p`}>Period</label>
            <select id={`${id}p`} value={period} onChange={(event) => setPeriod(event.target.value as ActivityPeriod)}>
              {PERIODS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}b`}>Branch</label>
            <select id={`${id}b`} value={ref ?? ''} onChange={(event) => setChosen(event.target.value)}>
              <option value="">{repo.head.branch ? `The one you’re on (${repo.head.branch})` : 'The commit you’re on'}</option>
              {(['local', 'remote'] as const).map((kind) => {
                const group = repo.refs.filter((each) => each.kind === kind);
                return (
                  group.length > 0 && (
                    <optgroup key={kind} label={kind === 'local' ? 'Your branches' : 'On the remote'}>
                      {group.map((each) => (
                        <option key={each.fullName} value={each.fullName}>
                          {each.name}
                        </option>
                      ))}
                    </optgroup>
                  )
                );
              })}
            </select>
          </div>
        </div>
      </header>
      <div className="compare-body">
        <p role="status">{error ?? (current ? describe(current, period) : 'Counting…')}</p>
        {current?.cut && (
          <p className="hint">
            There are more commits than this counts. Everything below is about the newest {current.commits.toLocaleString('en')}.
          </p>
        )}
        {repo.shallow && <p className="hint">Older commits aren’t on your computer, so they aren’t counted.</p>}
        {!error && current && current.commits > 0 && (
          <>
            <Weeks counted={current} />
            <People counted={current} />
            <Files counted={current} />
          </>
        )}
      </div>
    </main>
  );
}

function describe({ commits, peopleTotal }: Counted, period: ActivityPeriod): string {
  const when = PERIODS.find(([value]) => value === period)![2];
  if (commits === 0) return `No commits ${when}.`;
  return `${plural(commits, 'commit')} by ${plural(peopleTotal, 'person', 'people')} ${when}. Merges aren’t counted.`;
}

function Weeks({ counted: { weeks, weeksPerBar } }: { counted: Counted }) {
  const most = Math.max(...weeks.map((week) => week.commits), 1);
  const title = weeksPerBar === 1 ? 'Commits per week' : `Commits per ${weeksPerBar} weeks`;
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {/* The table below says the same to screen readers. */}
      <div aria-hidden="true">
        <p className="hint">Highest bar: {plural(most, 'commit')}</p>
        <div className="activity-chart">
          {weeks.map((week) => (
            <span key={week.start} className="activity-slot" title={`From ${day(week.start)}: ${plural(week.commits, 'commit')}`}>
              {week.commits > 0 && <span className="activity-bar" style={{ height: `${(week.commits / most) * 100}%` }} />}
            </span>
          ))}
        </div>
        <p className="activity-range hint">
          <span>{day(weeks[0]!.start)}</span>
          {weeks.length > 1 && <span>{day(weeks[weeks.length - 1]!.start)}</span>}
        </p>
      </div>
      {/* A table doesn’t get as narrow as it’s told, so the box around it hides it. */}
      <div className="visually-hidden">
        <table>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope="col">From</th>
              <th scope="col">Commits</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week.start}>
                <th scope="row">{day(week.start)}</th>
                <td>{week.commits}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function People({ counted: { people, peopleTotal } }: { counted: Counted }) {
  return (
    <section aria-label="Who made them">
      <h2>Who made them</h2>
      <p className="hint">In the order of their names. A commit made together counts for each of them.</p>
      <ul className="file-list" aria-label="People">
        {people.map((person) => (
          <li key={`${person.email} ${person.name}`} className="row activity-row">
            <span className="activity-what">
              <span className="row-name">{person.name}</span> <span className="row-detail">{person.email}</span>
            </span>
            <span>{plural(person.commits, 'commit')}</span>
          </li>
        ))}
      </ul>
      {peopleTotal > people.length && <p className="hint">{(peopleTotal - people.length).toLocaleString('en')} more aren’t listed.</p>}
    </section>
  );
}

function Files({ counted: { files } }: { counted: Counted }) {
  const client = useClient();
  const { report } = useOperations();
  return (
    <section aria-label="Files changed most often">
      <h2>Files changed most often</h2>
      <ul className="file-list" aria-label="Files">
        {files.map(({ path, commits }) => {
          const { name, folder } = splitPath(path);
          return (
            <li key={path} className="row activity-row">
              <span className="activity-what" title={path}>
                <span className="row-name">{name}</span> <span className="row-detail">{folder}</span>
              </span>
              <span>in {plural(commits, 'commit')}</span>
              <button
                type="button"
                className="secondary"
                aria-label={`Show history of ${path}`}
                onClick={() => void client.request('openGraph', { target: { file: path } }).catch(report)}
              >
                Show history
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
