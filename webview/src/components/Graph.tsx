import { type CSSProperties, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type GraphRow, layoutGraph } from '../../../src/shared/graph';
import type { GraphTarget } from '../../../src/shared/protocol';
import type { CommitSummary, LineRange, LogPage, Mode, Ref, RepoState, SearchKind } from '../../../src/shared/types';
import { fullDate, plural, shortVersion, splitPath, timeAgo } from '../lib/format';
import { lineBetween } from '../lib/history';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { laneColor } from '../lib/lanes';
import { Avatar } from './Avatar';
import { CommitPanel } from './CommitPanel';
import { Icon } from './Icon';

const ROW = 30;
const LANE = 15;
const MAX_LANES = 12;
const PAGE = 300;
const OVERSCAN = 10;
/** More would be hard to edit in a list. */
const MAX_EDITABLE = 100;
const SEARCHES: Record<SearchKind, { label: string; placeholder: string }> = {
  message: { label: 'Messages and authors', placeholder: 'Find by message, author or ID' },
  text: { label: 'Text in files', placeholder: 'Text that was added or removed' },
  file: { label: 'Files', placeholder: 'Name of a file or folder' },
};
const laneX = (lane: number) => LANE / 2 + 3 + Math.min(lane, MAX_LANES) * LANE;

/** What Git found in the whole history, which can go further back than the loaded graph. */
interface Found {
  query: string;
  page: LogPage | null;
  error: string | null;
}

export function Graph({ repo, mode }: { repo: RepoState; mode: Mode }) {
  const client = useClient();
  const [limit, setLimit] = useState(PAGE);
  const [page, setPage] = useState<LogPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<SearchKind>('message');
  const [found, setFound] = useState<Found | null>(null);
  const newest = useRef(0);

  // Load again only when a branch, a tag or HEAD moved, not after every edited file.
  const tips = useMemo(
    () => JSON.stringify([repo.root, repo.head.oid, repo.refs.map((ref) => [ref.fullName, ref.oid])]),
    [repo.root, repo.head.oid, repo.refs],
  );
  useEffect(() => {
    let current = true;
    client.request('getLog', { limit }).then(
      (next) => {
        if (!current) return;
        setPage(next);
        setError(null);
      },
      (reason: Error) => current && setError(reason.message),
    );
    return () => {
      current = false;
    };
  }, [client, limit, tips]);

  const commits = page?.commits;
  const layout = useMemo(() => layoutGraph(commits ?? []), [commits]);
  const refs = useMemo(() => refsByCommit(repo.refs), [repo.refs]);
  const query = search.trim().toLowerCase();
  const matches = useMemo(
    () => (query && commits ? commits.filter((commit) => matchesQuery(commit, query)).map((commit) => commit.oid) : null),
    [commits, query],
  );
  const matchSet = useMemo(() => (matches ? new Set(matches) : null), [matches]);
  const indexByOid = useMemo(() => new Map((commits ?? []).map((commit, index) => [commit.oid, index])), [commits]);
  const listed = found ? (found.page?.commits ?? []) : commits;
  const selectedCommit = listed?.some((commit) => commit.oid === selected) ? selected : null;

  const find = useCallback(async (text: string, request: () => Promise<LogPage>): Promise<void> => {
    const number = ++newest.current;
    const show = (result: Omit<Found, 'query'>) => {
      // An older search that ends late must not replace a newer one.
      if (number === newest.current) setFound({ query: text, ...result });
    };
    show({ page: null, error: null });
    try {
      show({ page: await request(), error: null });
    } catch (reason) {
      show({ page: null, error: (reason as Error).message });
    }
  }, []);
  const searchAll = useCallback(
    (searchKind: SearchKind, text: string) =>
      find(text, () => client.request('searchHistory', { kind: searchKind, query: text })),
    [client, find],
  );
  const showLines = useCallback(
    (lines: LineRange) => {
      setSearch('');
      setSelected(null);
      const which = lines.from === lines.to ? `line ${lines.from}` : `lines ${lines.from} to ${lines.to}`;
      void find(`${which} of ${splitPath(lines.path).name}`, () => client.request('getLineHistory', { lines }));
    },
    [client, find],
  );
  const closeResults = useCallback(() => {
    newest.current++;
    setFound(null);
  }, []);
  const showFile = useCallback(
    (path: string) => {
      setKind('file');
      setSearch(path);
      setSelected(null);
      void searchAll('file', path);
    },
    [searchAll],
  );

  // Something to show can arrive before the first commits do.
  const [target, setTarget] = useState<GraphTarget | null>(null);
  useEffect(() => client.onShow(setTarget), [client]);
  useEffect(() => {
    if (!target || !commits) return;
    setTarget(null);
    if ('file' in target) {
      showFile(target.file);
      return;
    }
    if ('lines' in target) {
      showLines(target.lines);
      return;
    }
    setSelected(target.commit);
    if (commits.some((commit) => commit.oid === target.commit)) closeResults();
    else void searchAll('message', target.commit);
  }, [target, commits, showFile, showLines, searchAll, closeResults]);

  const editable = useMemo(
    () => (commits && selectedCommit ? lineBetween(commits, repo.head.oid, selectedCommit, MAX_EDITABLE + 1) : null),
    [commits, repo.head.oid, selectedCommit],
  );
  const sinceThen = useMemo(
    () => (commits && selectedCommit ? lineBetween(commits, repo.head.oid, selectedCommit, MAX_EDITABLE + 1, true) : null),
    [commits, repo.head.oid, selectedCommit],
  );

  const submit = (backwards: boolean) => {
    if (kind !== 'message') {
      if (search.trim()) void searchAll(kind, search.trim());
      return;
    }
    if (!matches || matches.length === 0) return;
    const at = selectedCommit ? matches.indexOf(selectedCommit) : -1;
    const step = backwards ? (at <= 0 ? matches.length - 1 : at - 1) : (at + 1) % matches.length;
    setSelected(matches[step]!);
  };

  if (error) return <p className="empty">{error}</p>;
  if (!commits) return <p className="empty">Loading history…</p>;
  if (commits.length === 0) {
    return <p className="empty">No commits yet. Make your first one from the Git UI sidebar.</p>;
  }
  return (
    <main className="graph-view">
      <div className="graph-toolbar">
        <h1>
          <Icon name="graph" />
          {repo.name}
        </h1>
        <select
          className="search-kind"
          aria-label="Search in"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as SearchKind);
            closeResults();
          }}
        >
          {Object.entries(SEARCHES).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <div className="search">
          <Icon name="code:search" />
          <input
            type="search"
            aria-label="Find commits"
            placeholder={SEARCHES[kind].placeholder}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              closeResults();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit(event.shiftKey);
            }}
          />
        </div>
        <span className="hint" role="status">
          {found ? describeFound(found) : describeMatches(kind, query, matches)}
        </span>
        {found ? (
          <button type="button" className="link" onClick={closeResults}>
            Back to the graph
          </button>
        ) : (
          matches &&
          page!.hasMore && (
            <button type="button" className="link" onClick={() => void searchAll('message', search.trim())}>
              Search older commits too
            </button>
          )
        )}
      </div>
      {repo.shallow && <Shallow />}
      <div className="graph-body">
        {found ? (
          <CommitList
            key="found"
            label="Commits found"
            commits={listed!}
            rows={null}
            laneCount={0}
            refs={refs}
            repo={repo}
            selected={selectedCommit}
            matches={null}
            onSelect={setSelected}
            onReachEnd={() => {}}
          />
        ) : (
          <CommitList
            key="graph"
            label="Commits"
            commits={commits}
            rows={layout.rows}
            laneCount={layout.laneCount}
            refs={refs}
            repo={repo}
            selected={selectedCommit}
            matches={matchSet}
            onSelect={setSelected}
            onReachEnd={() => page!.hasMore && commits.length === limit && setLimit(limit + PAGE)}
          />
        )}
        {selectedCommit && (
          <CommitPanel
            key={selectedCommit}
            oid={selectedCommit}
            repo={repo}
            refs={refs.get(selectedCommit) ?? []}
            expert={mode === 'expert'}
            lane={layout.rows[indexByOid.get(selectedCommit) ?? -1]?.color ?? 0}
            editable={editable && editable.length <= MAX_EDITABLE ? editable : null}
            sinceThen={sinceThen && sinceThen.length <= MAX_EDITABLE ? sinceThen : null}
            onClose={() => setSelected(null)}
            onFileHistory={showFile}
          />
        )}
      </div>
    </main>
  );
}

/** Otherwise it looks as if the project began with the oldest commit here. */
function Shallow() {
  const { start, busy } = useOperations();
  return (
    <p className="graph-note">
      <Icon name="code:info" />
      <span>This copy of the project only has the most recent commits.</span>
      <button type="button" className="link" disabled={busy} onClick={() => void start({ type: 'getFullHistory', branches: true })}>
        Get the full history
      </button>
    </p>
  );
}

function describeMatches(kind: SearchKind, query: string, matches: string[] | null): string {
  if (!query) return '';
  if (kind !== 'message' || !matches) return 'Press Enter to search the whole history.';
  return `${plural(matches.length, 'match', 'matches')}${matches.length > 0 ? '. Press Enter for the next one.' : ''}`;
}

function describeFound({ query: text, page, error }: Found): string {
  const query = shortVersion(text);
  if (error) return error;
  if (!page) return 'Searching…';
  const { commits, hasMore } = page;
  if (commits.length === 0) return `Nothing found for “${query}”.`;
  return hasMore ? `The newest ${commits.length} commits for “${query}”` : `${plural(commits.length, 'commit')} for “${query}”`;
}

function CommitList({
  label,
  commits,
  rows,
  laneCount,
  refs,
  repo,
  selected,
  matches,
  onSelect,
  onReachEnd,
}: {
  label: string;
  commits: CommitSummary[];
  /** Null for a list without the graph. */
  rows: GraphRow[] | null;
  laneCount: number;
  refs: Map<string, Ref[]>;
  repo: RepoState;
  selected: string | null;
  matches: Set<string> | null;
  onSelect: (oid: string) => void;
  onReachEnd: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [windowRange, setWindowRange] = useState({ first: 0, last: 30, height: 600 });
  const indexMap = useMemo(() => new Map(commits.map((commit, index) => [commit.oid, index])), [commits]);
  const selectedIndex = selected ? (indexMap.get(selected) ?? -1) : -1;

  const updateWindow = useCallback((scrollTop: number, clientHeight: number) => {
    const height = clientHeight || 600;
    const nextFirst = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
    const nextLast = Math.ceil((scrollTop + height) / ROW) + OVERSCAN;
    setWindowRange((prev) =>
      prev.first === nextFirst && prev.last === nextLast && prev.height === height ? prev : { first: nextFirst, last: nextLast, height },
    );
  }, []);

  useLayoutEffect(() => {
    const element = scroller.current!;
    const measure = () => updateWindow(element.scrollTop, element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [updateWindow]);

  useEffect(() => {
    const element = scroller.current!;
    if (selectedIndex === -1) return;
    const top = selectedIndex * ROW;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW - element.clientHeight;
  }, [selectedIndex]);

  const first = Math.min(commits.length, windowRange.first);
  const last = Math.min(commits.length, windowRange.last);
  const width = laneX(Math.min(laneCount - 1, MAX_LANES)) + LANE / 2 + 3;

  const onKeyDown = (event: KeyboardEvent) => {
    if (commits.length === 0) return;
    const pageSize = Math.max(1, Math.floor(windowRange.height / ROW) - 1);
    const moves: Record<string, number> = {
      ArrowDown: selectedIndex + 1,
      ArrowUp: selectedIndex - 1,
      PageDown: selectedIndex + pageSize,
      PageUp: selectedIndex - pageSize,
      Home: 0,
      End: commits.length - 1,
    };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    onSelect(commits[Math.min(commits.length - 1, Math.max(0, target))]!.oid);
  };

  return (
    <div
      ref={scroller}
      className="commit-list"
      role="listbox"
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={selected && selectedIndex >= first && selectedIndex < last ? `commit-${selected}` : undefined}
      onKeyDown={onKeyDown}
      onScroll={(event) => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
        updateWindow(scrollTop, clientHeight);
        if (scrollTop + clientHeight > scrollHeight - ROW * 20) onReachEnd();
      }}
    >
      <div role="presentation" style={{ height: commits.length * ROW, position: 'relative' }}>
        {commits.slice(first, last).map((commit, offset) => {
          const index = first + offset;
          const isHead = commit.oid === repo.head.oid;
          const lane = rows?.[index]?.color ?? 0;
          return (
            <div
              key={commit.oid}
              id={`commit-${commit.oid}`}
              role="option"
              aria-selected={commit.oid === selected}
              aria-setsize={commits.length}
              aria-posinset={index + 1}
              className={`commit-row${rows ? '' : ' without-graph'}${matches && !matches.has(commit.oid) ? ' dimmed' : ''}`}
              style={{ top: index * ROW, height: ROW }}
              onClick={() => onSelect(commit.oid)}
            >
              {rows && (
                <Lanes row={rows[index]!} previous={rows[index - 1]} width={width} isHead={isHead} merge={commit.parents.length > 1} />
              )}
              <span className="commit-subject">
                {isHead && repo.head.branch === null && (
                  <span className="ref ref-current" style={tone(lane)}>
                    <Icon name="code:location" />
                    You are here
                  </span>
                )}
                {(refs.get(commit.oid) ?? []).map((ref) => (
                  <RefLabel
                    key={ref.fullName}
                    name={ref.name}
                    kind={ref.kind}
                    current={ref.kind === 'local' && ref.name === repo.head.branch}
                    lane={lane}
                  />
                ))}
                <span className="ellipsis">{commit.subject || '(no message)'}</span>
              </span>
              <span className="commit-author">
                <Avatar name={commit.author} email={commit.email} />
                <span className="ellipsis">{commit.author}</span>
              </span>
              <time
                className="commit-date"
                dateTime={Number.isFinite(commit.date) ? new Date(commit.date * 1000).toISOString() : undefined}
                title={fullDate(commit.date)}
              >
                {timeAgo(commit.date)}
              </time>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const tone = (lane: number) => ({ '--tone': laneColor(lane) }) as CSSProperties;

/** A branch or tag, in the color of the lane it sits on. */
export function RefLabel({
  name,
  kind,
  current,
  lane,
}: {
  name: string;
  kind: Ref['kind'];
  current: boolean;
  lane: number;
}) {
  const icon = kind === 'tag' ? 'code:tag' : kind === 'remote' ? 'remote' : current ? 'code:check' : 'branch';
  return (
    <span className={`ref ref-${current ? 'current' : kind}`} style={tone(lane)}>
      <Icon name={icon} />
      {current && <span className="visually-hidden">Current branch: </span>}
      {name}
    </span>
  );
}

/** One row of the graph. Lines from the row above arrive at the top half, and new ones leave below. */
function Lanes({
  row,
  previous,
  width,
  isHead,
  merge,
}: {
  row: GraphRow;
  previous: GraphRow | undefined;
  width: number;
  isHead: boolean;
  merge: boolean;
}) {
  const middle = ROW / 2;
  const line = (from: number, to: number, y: number) => {
    const [x1, x2] = [laneX(from), laneX(to)];
    return x1 === x2 ? `M${x1} ${y}V${y + ROW}` : `M${x1} ${y}C${x1} ${y + middle} ${x2} ${y + middle} ${x2} ${y + ROW}`;
  };
  return (
    <svg className="lanes" width={width} height={ROW} aria-hidden="true">
      {previous?.segments.map((s) => (
        <path key={`in-${s.from}-${s.to}-${s.color}`} d={line(s.from, s.to, -middle)} stroke={laneColor(s.color)} />
      ))}
      {row.segments.map((s) => (
        <path key={`out-${s.from}-${s.to}-${s.color}`} d={line(s.from, s.to, middle)} stroke={laneColor(s.color)} />
      ))}
      {isHead && <circle className="head-ring" cx={laneX(row.lane)} cy={middle} r={7.5} stroke={laneColor(row.color)} />}
      {/* Merges are hollow, so the commits with work of their own stand out. */}
      <circle
        className={merge ? 'node merge-node' : 'node'}
        cx={laneX(row.lane)}
        cy={middle}
        r={merge ? 3.5 : 4.5}
        stroke={laneColor(row.color)}
        fill={merge ? undefined : laneColor(row.color)}
      />
    </svg>
  );
}

function refsByCommit(refs: Ref[]): Map<string, Ref[]> {
  const map = new Map<string, Ref[]>();
  for (const ref of refs) {
    let list = map.get(ref.oid);
    if (!list) {
      list = [];
      map.set(ref.oid, list);
    }
    list.push(ref);
  }
  return map;
}

function matchesQuery(commit: CommitSummary, query: string): boolean {
  return (
    commit.oid.startsWith(query) ||
    commit.subject.toLowerCase().includes(query) ||
    commit.author.toLowerCase().includes(query) ||
    commit.email.toLowerCase().includes(query)
  );
}
