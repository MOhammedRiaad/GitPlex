import type { BisectAnswer, BisectState, CommitSummary, RepoState } from '../../../src/shared/types';
import { plural, shortVersion, timeAgo } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { Icon, type IconName } from './Icon';

const ANSWERS: { answer: BisectAnswer; label: string; icon: IconName; title: string }[] = [
  { answer: 'good', label: 'It works', icon: 'code:pass', title: 'The problem isn’t in this version' },
  { answer: 'bad', label: 'It’s broken', icon: 'code:error', title: 'The problem is already in this version' },
  { answer: 'skip', label: 'Can’t tell', icon: 'code:question', title: 'Skip this version, for example when it doesn’t start' },
];

/** Guides through the search for the commit that broke something, one question at a time. */
export function Bisect({ repo, beginner }: { repo: RepoState; beginner: boolean }) {
  const { start, busy } = useOperations();
  const { bisect } = repo;
  if (!bisect) return null;
  const { result } = bisect;
  return (
    <section className="finder" aria-label="Finding the broken commit">
      {result ? <Result result={result} beginner={beginner} /> : <Question bisect={bisect} beginner={beginner} />}
      <button
        type="button"
        className={result ? 'primary' : 'secondary'}
        disabled={busy}
        onClick={() => void start({ type: 'bisectReset' })}
      >
        Stop and go back to {shortVersion(bisect.start)}
      </button>
    </section>
  );
}

function Question({ bisect, beginner }: { bisect: BisectState; beginner: boolean }) {
  const { start, busy } = useOperations();
  const { current, suspects, checksLeft } = bisect;
  return (
    <>
      <h2>
        <Icon name="find-broken" />
        Does this version work?
      </h2>
      {current && <Commit commit={current} />}
      {beginner && <p className="hint">Your files are from this commit now. Run your project as usual, then answer.</p>}
      <div className="finder-answers">
        {ANSWERS.map(({ answer, label, icon, title }) => (
          <button
            key={answer}
            type="button"
            className="secondary"
            title={title}
            disabled={busy || !current}
            onClick={() => void start({ type: 'bisectMark', answer })}
          >
            <Icon name={icon} />
            {label}
          </button>
        ))}
      </div>
      <p className="hint">
        {suspects > 0
          ? `${plural(suspects, 'commit')} could be the cause. About ${plural(checksLeft, 'more check')}.`
          : 'Git needs one version that works and one that’s broken before it can search.'}
      </p>
      {suspects > 0 && (
        <button
          type="button"
          className="link"
          title="Runs a command on each version, such as your tests, and answers for you"
          disabled={busy}
          onClick={() => void start({ type: 'bisectRun', command: '' })}
        >
          Let a command answer
        </button>
      )}
    </>
  );
}

function Result({ result, beginner }: { result: CommitSummary[]; beginner: boolean }) {
  const client = useClient();
  const found = result.length === 1 ? result[0]! : null;
  return (
    <>
      <h2>
        <Icon name="find-broken" />
        {found ? 'This commit broke it' : `One of these ${result.length} commits broke it`}
      </h2>
      {!found && <p className="hint">The versions between them were skipped, so Git can’t say which one.</p>}
      <ul className="finder-result" aria-label="Commits that broke it">
        {result.map((commit) => (
          <li key={commit.oid}>
            <Commit commit={commit} />
            <button
              type="button"
              className="link"
              aria-label={`Show ${commit.subject} in the graph`}
              onClick={() => void client.request('openGraph', { target: { commit: commit.oid } })}
            >
              Show
            </button>
          </li>
        ))}
      </ul>
      {beginner && found && (
        <p className="hint">Look at what it changed. After you go back, you can fix the code or revert this commit.</p>
      )}
    </>
  );
}

function Commit({ commit }: { commit: CommitSummary }) {
  return (
    <p className="finder-commit">
      <strong>{commit.subject || '(no message)'}</strong>{' '}
      <span className="hint">
        {commit.author}, {timeAgo(commit.date)}
      </span>
    </p>
  );
}
