import { type FormEvent, useId, useRef, useState } from 'react';
import type { SearchTarget } from '../../../src/shared/protocol';
import type { FileMatches, FoundInFiles, LineMatch, Mode, RepoState } from '../../../src/shared/types';
import { plural, splitPath, versionName } from '../lib/format';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { Icon } from './Icon';
import { useLongList } from './LongList';
import { VersionSelect } from './VersionSelect';

type Result = { status: 'searching' } | { status: 'found'; found: FoundInFiles; query: string } | { status: 'failed'; problem: string };

/** A tab that finds text in the files of any version, without switching to it. */
export function SearchFiles({ repo, mode, target }: { repo: RepoState; mode: Mode; target: SearchTarget }) {
  const client = useClient();
  const id = useId();
  const [version, setVersion] = useState(target.version);
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [pattern, setPattern] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const newest = useRef(0);
  if (repo.root !== target.root) {
    return <p className="empty">This is about another repository. Choose that one in the sidebar to go on.</p>;
  }

  const search = async (next: { version?: string; matchCase?: boolean; pattern?: boolean } = {}) => {
    if (!query) return;
    const number = ++newest.current;
    setResult({ status: 'searching' });
    let answer: Result;
    try {
      answer = { status: 'found', query, found: await client.request('searchFiles', { version, query, matchCase, pattern: pattern && mode === 'expert', ...next }) };
    } catch (error) {
      answer = { status: 'failed', problem: (error as Error).message };
    }
    // An older search that ends late must not replace a newer one.
    if (number === newest.current) setResult(answer);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void search();
  };
  return (
    <main className="compare-view">
      <form className="compare-header" role="search" onSubmit={submit}>
        <h1>
          <Icon name="code:search" />
          Search files
        </h1>
        <div className="compare-choice">
          <div className="field">
            <label htmlFor={id}>Text to find</label>
            <input id={id} type="text" value={query} maxLength={1000} autoComplete="off" spellCheck={false} autoFocus onChange={(event) => setQuery(event.target.value)} />
          </div>
          <VersionSelect
            label="In the files of"
            value={version}
            refs={repo.refs}
            onChange={(next) => {
              setVersion(next);
              if (result) void search({ version: next });
            }}
          />
          <button type="submit" className="primary" disabled={!query}>
            Search
          </button>
        </div>
        <div className="button-row">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={matchCase}
              onChange={(event) => {
                setMatchCase(event.target.checked);
                if (result) void search({ matchCase: event.target.checked });
              }}
            />
            Match upper and lower case
          </label>
          {mode === 'expert' && (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={pattern}
                onChange={(event) => {
                  setPattern(event.target.checked);
                  if (result) void search({ pattern: event.target.checked });
                }}
              />
              Regular expression
            </label>
          )}
        </div>
      </form>
      <div className="compare-body">
        <p role="status">{describe(result, version)}</p>
        {result?.status === 'found' && <Files key={`${result.found.version.oid} ${result.query}`} found={result.found} />}
        {!result && <p className="hint">To find the commit that added or removed a text, use the search in the commit graph.</p>}
      </div>
    </main>
  );
}

function describe(result: Result | null, version: string): string {
  if (!result) return 'Looks through all files of a branch, tag or commit. Your own files stay as they are.';
  if (result.status === 'searching') return 'Searching…';
  if (result.status === 'failed') return result.problem;
  const { files, lines, more } = result.found;
  if (lines === 0) return `No file of ${versionName(version)} has “${result.query}”.`;
  if (more) return `${lines.toLocaleString('en')} lines have “${result.query}”. These are the first ones.`;
  return `“${result.query}” is in ${plural(lines, 'line')} of ${plural(files.length, 'file')}.`;
}

function Files({ found: { files, version } }: { found: FoundInFiles }) {
  return files.map((file, index) => <File key={file.path} file={file} commit={version.oid} open={index < 20} />);
}

function File({ file: { path, matches }, commit, open }: { file: FileMatches; commit: string; open: boolean }) {
  const { name, folder } = splitPath(path);
  const [shown, more] = useLongList(matches);
  return (
    <details open={open}>
      <summary>
        <span className="row-name">{name}</span> <span className="row-detail">{folder}</span>
      </summary>
      <ul className="file-list" aria-label={`Lines in ${path}`}>
        {shown.map((match) => (
          <Line key={match.line} path={path} commit={commit} match={match} />
        ))}
        {more}
      </ul>
    </details>
  );
}

function Line({ path, commit, match: { line, text, start, end } }: { path: string; commit: string; match: LineMatch }) {
  const client = useClient();
  const { report } = useOperations();
  return (
    <li className="row">
      <button
        type="button"
        className="row-main found-line"
        title="Open the file as it was in this version"
        onClick={() => void client.request('openVersion', { commit, path, line }).catch(report)}
      >
        <span className="row-detail">{line}</span>
        <code>
          {start === undefined || end === undefined ? (
            text
          ) : (
            <>
              {text.slice(0, start)}
              <mark>{text.slice(start, end)}</mark>
              {text.slice(end)}
            </>
          )}
        </code>
      </button>
    </li>
  );
}
