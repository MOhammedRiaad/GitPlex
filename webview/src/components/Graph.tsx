import { type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type GraphRow, layoutGraph } from '../../../src/shared/graph';
import type { MenuTarget, ViewMenuAction } from '../../../src/shared/menu';
import type { GraphTarget } from '../../../src/shared/protocol';
import type { CommitDetails, CommitSummary, LineRange, LogPage, Mode, Ref, RepoState, SearchKind, WebsiteInfo } from '../../../src/shared/types';
import { BRANCH_ACTIONS, branchContext, branchFacts, namesOnRemote, TAG_ACTIONS, tagContext } from '../lib/branchActions';
import { COMMIT_ACTIONS, type CommitData, commitContext, type CommitFacts } from '../lib/commitActions';
import { COMMITS_ACTIONS, type CommitsFacts, commitsContext, commitsFacts, type CommitsTools } from '../lib/commitsActions';
import { fullDate, plural, shortVersion, splitPath, timeAgo } from '../lib/format';
import { useEditCommits } from '../lib/editCommits';
import { editableLine, historyOfHead, lineBetween, NOT_EDITABLE, whyNotEditable } from '../lib/history';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useMenu } from '../lib/menu';
import { laneColor } from '../lib/lanes';
import { collapse, extend, type Listed, MAX_SELECTED, moveTo, NOTHING, only, prune, remove, type Selection, toggle } from '../lib/selection';
import { Avatar } from './Avatar';
import { CommitPanel } from './CommitPanel';
import { EVERYTHING, filterLabel, type GraphFilter, GraphFilterDialog, listNames, shownRefs } from './GraphFilter';
import { Icon } from './Icon';
import { SelectionPanel } from './SelectionPanel';
import { useWebsite } from './Website';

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
const NO_NOTES: ReadonlySet<string> = new Set();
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
  const [selection, setSelection] = useState<Selection>(NOTHING);
  // Another filter or list starts over with several. One commit stays selected when it’s listed there too.
  const startOver = useCallback(() => setSelection((before) => (before.chosen.size > 1 ? NOTHING : before)), []);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<SearchKind>('message');
  const [found, setFound] = useState<Found | null>(null);
  const showingFound = useRef(false);
  showingFound.current = found !== null;
  const view = useRef<HTMLElement>(null);
  const newest = useRef(0);
  // Here, and not for each commit, so that moving through the list stays fast.
  const website = useWebsite(repo);
  const [filter, setFilter] = useState<GraphFilter>(EVERYTHING);
  const [choosing, setChoosing] = useState(false);
  /** Why the choice was given up, until something else is chosen. */
  const [dropped, setDropped] = useState<string | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const editCommits = useEditCommits(repo);

  // Branches that disappeared are dropped, and with none left everything shows again.
  useEffect(() => {
    if (filter.show === 'chosen') {
      const existing = new Set(repo.refs.map((ref) => ref.fullName));
      const refs = filter.refs.filter((name) => existing.has(name));
      if (refs.length === filter.refs.length) return;
      if (refs.length === 0) setDropped('The branches you chose don’t exist anymore, so all of them are shown.');
      setFilter({ ...filter, show: refs.length === 0 ? 'all' : 'chosen', refs });
    } else if (filter.show === 'current' && !repo.head.branch) {
      setDropped('You aren’t on a branch anymore, so all of them are shown.');
      setFilter({ ...filter, show: 'all' });
    }
  }, [filter, repo.refs, repo.head.branch]);
  const names = shownRefs(filter, repo);
  const request = useMemo(
    () => JSON.stringify({ ...(names ? { refs: names } : {}), ...(filter.firstParent ? { firstParent: true } : {}) }),
    [names, filter.firstParent],
  );
  const filtered = filter.show !== 'all' || filter.firstParent;

  // Commits with a note get a mark. Asked for next to the history, so that it isn’t slower.
  const [noted, setNoted] = useState<ReadonlySet<string>>(NO_NOTES);
  useEffect(() => {
    let current = true;
    if (!repo.notes) {
      setNoted(NO_NOTES);
      return;
    }
    client.request('getNotedCommits', {}).then(
      (oids) => current && setNoted(new Set(oids)),
      // Only a mark, so the history is fine without it.
      () => current && setNoted(NO_NOTES),
    );
    return () => {
      current = false;
    };
  }, [client, repo.root, repo.notes]);

  // Load again only when a branch, a tag or HEAD moved, not after every edited file.
  const tips = useMemo(
    () => JSON.stringify([repo.root, repo.head.oid, repo.refs.map((ref) => [ref.fullName, ref.oid])]),
    [repo.root, repo.head.oid, repo.refs],
  );
  useEffect(() => {
    let current = true;
    const chosen = JSON.parse(request) as { refs?: string[]; firstParent?: boolean };
    // The branch is gone before the effect above has said so.
    if (chosen.refs?.length === 0) return;
    client.request('getLog', { limit, ...chosen }).then(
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
  }, [client, limit, tips, request]);

  const commits = page?.commits;
  const layout = useMemo(() => layoutGraph(filter.firstParent ? mainLines(commits ?? []) : (commits ?? [])), [commits, filter.firstParent]);
  const refs = useMemo(() => refsByCommit(repo.refs), [repo.refs]);
  const query = search.trim().toLowerCase();
  const matches = useMemo(
    () => (query && commits ? commits.filter((commit) => matchesQuery(commit, query)).map((commit) => commit.oid) : null),
    [commits, query],
  );
  const matchSet = useMemo(() => (matches ? new Set(matches) : null), [matches]);
  const indexByOid = useMemo(() => new Map((commits ?? []).map((commit, index) => [commit.oid, index])), [commits]);
  const listed = useMemo(() => (found ? (found.page?.commits ?? []) : commits), [found, commits]);
  const listedRows = useMemo((): Listed => {
    const oids = (listed ?? []).map((commit) => commit.oid);
    return { oids, index: new Map(oids.map((oid, index) => [oid, index])) };
  }, [listed]);
  // Only what’s listed counts as selected.
  const shown = useMemo(() => prune(selection, (oid) => listedRows.index.has(oid)), [selection, listedRows]);
  const selectedCommit = shown.chosen.size === 1 ? [...shown.chosen][0]! : null;
  // What the history no longer has is forgotten, so that it doesn’t come back selected.
  useEffect(() => {
    if (!commits || showingFound.current) return;
    setSelection((before) => prune(before, (oid) => indexByOid.has(oid)));
  }, [commits, indexByOid]);

  const find = useCallback(async (text: string, request: () => Promise<LogPage>): Promise<void> => {
    const number = ++newest.current;
    startOver();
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
  }, [startOver]);
  const searchAll = useCallback(
    (searchKind: SearchKind, text: string) =>
      find(text, () => client.request('searchHistory', { kind: searchKind, query: text })),
    [client, find],
  );
  const showLines = useCallback(
    (lines: LineRange) => {
      setSearch('');
      setSelection(NOTHING);
      const which = lines.from === lines.to ? `line ${lines.from}` : `lines ${lines.from} to ${lines.to}`;
      void find(`${which} of ${splitPath(lines.path).name}`, () => client.request('getLineHistory', { lines }));
    },
    [client, find],
  );
  const closeResults = useCallback(() => {
    newest.current++;
    if (showingFound.current) startOver();
    setFound(null);
  }, [startOver]);
  const showFile = useCallback(
    (path: string) => {
      setKind('file');
      setSearch(path);
      setSelection(NOTHING);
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
    setSelection(only(target.commit));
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

  const notEditable = useMemo(
    () => (commits && selectedCommit ? whyNotEditable(commits, repo.head.oid, selectedCommit, MAX_EDITABLE) : null),
    [commits, repo.head.oid, selectedCommit],
  );

  // For the menus of the rows: once for every history, and not for each row.
  const headHistory = useMemo(() => historyOfHead(commits ?? [], repo.head.oid), [commits, repo.head.oid]);
  const editableCommits = useMemo(() => {
    const line = editableLine(commits ?? [], repo.head.oid, MAX_EDITABLE);
    return { line, at: new Map(line.map((commit, index) => [commit.oid, index])) };
  }, [commits, repo.head.oid]);
  const factsOf = (commit: CommitSummary): CommitFacts => {
    const editable = editableCommits.at.has(commit.oid);
    // With only the main lines, a commit can be in the history through a line that isn’t listed.
    const elsewhere = headHistory !== null && !filter.firstParent && indexByOid.has(commit.oid);
    return {
      repo,
      oid: commit.oid,
      parents: commit.parents.length,
      inHead: editable || headHistory?.has(commit.oid) ? true : elsewhere ? false : null,
      editable,
      expert: mode === 'expert',
      website: website?.available === true,
    };
  };

  const onRemote = useMemo(() => namesOnRemote(repo), [repo]);
  const branchOf = (ref: Ref) => branchFacts(repo, ref, { website, onRemote });
  const labelContext = (ref: Ref) => JSON.stringify(ref.kind === 'tag' ? tagContext(ref) : branchContext(branchOf(ref)));
  const factsOfSeveral = (chosen: readonly CommitSummary[]) =>
    commitsFacts({
      repo,
      commits: chosen,
      inHead: (commit) => factsOf(commit).inHead,
      editable: editableCommits.line,
      position: editableCommits.at,
      // One that isn’t in the branch has another reason.
      whyNot: (oid) => (headHistory?.has(oid) ? whyNotEditable(commits ?? [], repo.head.oid, oid, MAX_EDITABLE) : null),
    });
  /** In the order of the list, which is newest first. */
  const inOrder = (oids: Iterable<string>) =>
    [...oids]
      .flatMap((oid) => listedRows.index.get(oid) ?? [])
      .sort((a, b) => a - b)
      .map((index) => listed![index]!);
  const several = shown.chosen.size > 1 ? factsOfSeveral(inOrder(shown.chosen)) : null;

  const { start, busy, report, explain } = useOperations();
  // Something can be started while the messages of commits are read.
  const running = useRef(busy);
  running.current = busy;
  const severalTools: CommitsTools = {
    client,
    start,
    report,
    idle: () => !running.current && !document.querySelector('dialog[open]'),
  };

  useGraphMenu({
    repo,
    commits,
    listed,
    factsOf,
    factsOfSeveral: (oids) => {
      const chosen = inOrder(oids);
      return chosen.length === oids.length ? factsOfSeveral(chosen) : null;
    },
    severalTools,
    editableCommits: editableCommits.line,
    branchOf,
    server: website?.name ?? null,
  });
  // Made once, and not for every selected row.
  const severalContext = several ? JSON.stringify(commitsContext(several)) : null;
  const menu: RowMenu = {
    commit: (commit) => (severalContext && shown.chosen.has(commit.oid) ? severalContext : JSON.stringify(commitContext(factsOf(commit)))),
    // With the keyboard, the menu opens for the list, which has the focus. The IDs are here once, not on every row.
    list: (active) =>
      JSON.stringify({
        gitplexRoot: repo.root,
        ...(several
          ? { gitplexCommits: several.commits.map((commit) => commit.oid), ...commitsContext(several) }
          : active && shown.chosen.has(active.oid)
            ? commitContext(factsOf(active))
            : {}),
      }),
    label: labelContext,
  };
  const select = (next: Selection | null) => (next ? setSelection(next) : explain(`You can select up to ${MAX_SELECTED} commits.`));
  const takeOut = (oid: string) => {
    const next = remove(shown, oid);
    setSelection(next);
    // The panel of several goes away with the button that was used.
    if (next.chosen.size === 1) view.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
  };

  const submit = (backwards: boolean) => {
    if (kind !== 'message') {
      if (search.trim()) void searchAll(kind, search.trim());
      return;
    }
    if (!matches || matches.length === 0) return;
    const at = shown.active ? matches.indexOf(shown.active) : -1;
    const step = backwards ? (at <= 0 ? matches.length - 1 : at - 1) : (at + 1) % matches.length;
    setSelection(only(matches[step]!));
  };

  if (error) return <p role="alert" className="empty">{error}</p>;
  if (!commits) return <p role="status" className="empty">Loading history…</p>;
  if (commits.length === 0 && !filtered) {
    return <p className="empty">No commits yet. Make your first one from the GitPlex sidebar.</p>;
  }
  return (
    <main className="graph-view" ref={view}>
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
        <button ref={filterButton} type="button" className="secondary" aria-haspopup="dialog" onClick={() => setChoosing(true)}>
          <Icon name="code:filter" />
          {filterLabel(filter)}
        </button>
        <button type="button" className="secondary" aria-haspopup="dialog" onClick={editCommits}>
          <Icon name="edit-commits" />
          Edit commits
        </button>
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
          (page!.hasMore || filtered) && (
            <button type="button" className="link" onClick={() => void searchAll('message', search.trim())}>
              {page!.hasMore ? 'Search older commits too' : 'Search hidden commits too'}
            </button>
          )
        )}
      </div>
      {repo.shallow && <Shallow />}
      {(filtered || dropped) && !found && (
        <p className="graph-note" role="status">
          <Icon name="code:filter" />
          <span>{dropped && !filtered ? dropped : describeFilter(filter, names ?? [])}</span>
          <button
            type="button"
            className="link"
            onClick={() => {
              startOver();
              setDropped(null);
              setFilter(EVERYTHING);
              filterButton.current?.focus();
            }}
          >
            {!filtered ? 'Close' : filter.show === 'all' ? 'Show all commits' : 'Show all branches'}
          </button>
        </p>
      )}
      {choosing && (
        <GraphFilterDialog
          repo={repo}
          mode={mode}
          filter={filter}
          onApply={(next) => {
            setChoosing(false);
            setDropped(null);
            setSelection(NOTHING);
            setFilter(next);
            filterButton.current?.focus();
          }}
          onClose={() => {
            setChoosing(false);
            filterButton.current?.focus();
          }}
        />
      )}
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
            noted={noted}
            listed={listedRows}
            selection={shown}
            matches={null}
            menu={menu}
            onSelect={select}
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
            noted={noted}
            listed={listedRows}
            selection={shown}
            matches={matchSet}
            menu={menu}
            onSelect={select}
            onReachEnd={() => page!.hasMore && commits.length === limit && setLimit(limit + PAGE)}
          />
        )}
        {selectedCommit && (
          <CommitPanel
            key={selectedCommit}
            oid={selectedCommit}
            repo={repo}
            website={website}
            refs={refs.get(selectedCommit) ?? []}
            expert={mode === 'expert'}
            lane={layout.rows[indexByOid.get(selectedCommit) ?? -1]?.color ?? 0}
            editable={editable && editable.length <= MAX_EDITABLE ? editable : null}
            notEditable={notEditable}
            sinceThen={sinceThen && sinceThen.length <= MAX_EDITABLE ? sinceThen : null}
            onClose={() => setSelection(NOTHING)}
            onFileHistory={showFile}
          />
        )}
        {several && <SelectionPanel facts={several} tools={severalTools} onRemove={takeOut} onClose={() => setSelection(NOTHING)} />}
      </div>
    </main>
  );
}

/**
 * For the main line only, Git still names every parent of a merge. Lines to commits that aren’t listed would
 * run on forever.
 */
function mainLines(commits: CommitSummary[]): CommitSummary[] {
  const listed = new Set(commits.map((commit) => commit.oid));
  return commits.map((commit) => ({ ...commit, parents: commit.parents.filter((parent, index) => index === 0 || listed.has(parent)) }));
}

function describeFilter({ show, firstParent }: GraphFilter, names: readonly string[]): string {
  const branches = show === 'all' ? '' : `Only ${listNames(names)} ${names.length === 1 ? 'is' : 'are'} shown. Other branches are hidden.`;
  const main = firstParent ? 'Only the main line of each branch is shown, without commits that came in through merges.' : '';
  return [branches, main].filter(Boolean).join(' ');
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

interface RowMenu {
  commit(commit: CommitSummary): string;
  list(active: CommitSummary | undefined): string;
  label(ref: Ref): string;
}

const GONE = 'Right-click it again to see what you can do.';

/** Runs what was chosen in the menu of a commit, or of a label in a row. */
function useGraphMenu({
  repo,
  commits,
  listed,
  factsOf,
  factsOfSeveral,
  severalTools,
  editableCommits,
  branchOf,
  server,
}: {
  repo: RepoState;
  /** Those of the graph, and those that are shown. */
  commits: CommitSummary[] | undefined;
  listed: CommitSummary[] | undefined;
  factsOf: (commit: CommitSummary) => CommitFacts;
  /** Null when one of them isn’t listed. */
  factsOfSeveral: (oids: readonly string[]) => CommitsFacts | null;
  severalTools: CommitsTools;
  editableCommits: CommitSummary[];
  branchOf: (ref: Ref) => ReturnType<typeof branchFacts>;
  server: WebsiteInfo['name'] | null;
}) {
  const client = useClient();
  const { start, busy, report, explain } = useOperations();
  // Something can have started while the details of a commit were read.
  const running = useRef(busy);
  running.current = busy;
  const tools = { client, start, report };

  const onCommit = async (chosen: ViewMenuAction, oid: string | undefined) => {
    const action = COMMIT_ACTIONS.find((candidate) => `commit.${candidate.id}` === chosen);
    if (!action || (busy && !action.whileBusy)) return;
    const commit = listed?.find((candidate) => candidate.oid === oid) ?? commits?.find((candidate) => candidate.oid === oid);
    if (!commit) return explain('That commit isn’t shown anymore.', GONE);
    const at = editableCommits.findIndex((candidate) => candidate.oid === commit.oid);
    let data: CommitData = {
      ...factsOf(commit),
      commit,
      details: null,
      line: at === -1 ? null : editableCommits.slice(0, at + 1),
      sinceThen: null,
      server,
    };
    const refuse = () => {
      const why = commits && data.inHead && whyNotEditable(commits, repo.head.oid, commit.oid, MAX_EDITABLE);
      if (['changeMessage', 'edit', 'split'].includes(action.id) && !data.editable && why) return explain(NOT_EDITABLE[why]);
      if (action.id === 'split' && data.files === 0) return explain('This commit changes no files, so there’s nothing to split.');
      explain('That isn’t possible for this commit anymore.', GONE);
    };
    if (!action.applies(data)) return refuse();
    if (action.needsDetails) {
      let details: CommitDetails;
      try {
        details = await client.request('getCommit', { oid: commit.oid });
      } catch (error) {
        return report(error);
      }
      if (running.current || document.querySelector('dialog[open]')) return;
      data = { ...data, details, inHead: details.inHead, files: details.files.length };
      if (!action.applies(data)) return refuse();
    }
    action.run(data, tools);
  };

  const onRef = (chosen: ViewMenuAction, name: string | undefined) => {
    const ref = repo.refs.find((candidate) => candidate.fullName === name);
    const [section, id] = chosen.split('.');
    if (section === 'tag') {
      const action = TAG_ACTIONS.find((candidate) => candidate.id === id);
      if (!action || busy) return;
      if (!ref) return explain('That tag isn’t there anymore.');
      return action.run({ repo, tag: ref }, tools);
    }
    const action = BRANCH_ACTIONS.find((candidate) => candidate.id === id);
    if (!action || (busy && !action.whileBusy)) return;
    if (!ref) return explain('That branch isn’t there anymore.');
    const facts = branchOf(ref);
    if (!action.applies(facts)) return explain('That isn’t possible for this branch anymore.', GONE);
    action.run(facts, tools);
  };

  const onSeveral = (chosen: ViewMenuAction, oids: readonly string[]) => {
    const action = COMMITS_ACTIONS.find((candidate) => `commits.${candidate.id}` === chosen);
    if (!action || (busy && !action.whileBusy)) return;
    const facts = factsOfSeveral(oids);
    if (!facts) return explain('Those commits aren’t shown anymore.', GONE);
    if (!action.applies(facts)) return explain('That isn’t possible for these commits anymore.', GONE);
    action.run(facts, severalTools);
  };

  useMenu((action, target: MenuTarget) => {
    if (action.startsWith('commits.')) onSeveral(action, target.commits ?? []);
    else if (action.startsWith('commit.')) void onCommit(action, target.commit);
    else onRef(action, target.ref);
  });
}

function CommitList({
  label,
  commits,
  rows,
  laneCount,
  refs,
  repo,
  noted,
  listed,
  selection,
  matches,
  menu,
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
  noted: ReadonlySet<string>;
  /** The IDs of `commits` and their positions. */
  listed: Listed;
  selection: Selection;
  matches: Set<string> | null;
  /** What the menu of a right click is told. */
  menu: RowMenu;
  /** Null when the gesture would select too many. */
  onSelect: (next: Selection | null) => void;
  onReachEnd: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [windowRange, setWindowRange] = useState({ first: 0, last: 30, height: 600 });
  const { active, chosen } = selection;
  const activeIndex = active ? (listed.index.get(active) ?? -1) : -1;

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
    if (activeIndex === -1) return;
    const top = activeIndex * ROW;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW - element.clientHeight;
  }, [activeIndex]);

  const first = Math.min(commits.length, windowRange.first);
  const last = Math.min(commits.length, windowRange.last);
  const width = laneX(Math.min(laneCount - 1, MAX_LANES)) + LANE / 2 + 3;

  const onKeyDown = (event: KeyboardEvent) => {
    if (commits.length === 0) return;
    const ctrl = event.ctrlKey || event.metaKey;
    if (event.key === 'Escape') {
      if (chosen.size < 2) return;
      event.preventDefault();
      event.stopPropagation();
      return onSelect(collapse(selection));
    }
    if (event.key === ' ' && ctrl) {
      event.preventDefault();
      if (activeIndex !== -1) onSelect(toggle(selection, active!));
      return;
    }
    const pageSize = Math.max(1, Math.floor(windowRange.height / ROW) - 1);
    const moves: Record<string, number> = {
      ArrowDown: activeIndex + 1,
      ArrowUp: activeIndex - 1,
      PageDown: activeIndex + pageSize,
      PageUp: activeIndex - pageSize,
      Home: 0,
      End: commits.length - 1,
    };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const oid = commits[Math.min(commits.length - 1, Math.max(0, target))]!.oid;
    if (event.shiftKey) onSelect(extend(selection, listed, oid, ctrl));
    else if (ctrl) onSelect(moveTo(selection, oid));
    else onSelect(only(oid));
  };

  const onRowClick = (oid: string, event: ReactMouseEvent) => {
    const ctrl = event.ctrlKey || event.metaKey;
    onSelect(event.shiftKey ? extend(selection, listed, oid, ctrl) : ctrl ? toggle(selection, oid) : only(oid));
  };

  /** With the keyboard, the list has the focus, and the menu would open in the middle of it. */
  const onContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    const row = active && event.currentTarget.querySelector<HTMLElement>(`[id="commit-${active}"]`);
    const byMouse = event.button === 2 || event.ctrlKey;
    if (!byMouse && !row) return;
    // The empty part below the commits isn’t about any of them.
    event.preventDefault();
    if (byMouse || !row) return;
    const { left, bottom } = (row.querySelector('.commit-subject') ?? row).getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left, clientY: bottom }));
  };

  return (
    <div
      ref={scroller}
      className="commit-list"
      role="listbox"
      aria-label={label}
      aria-multiselectable="true"
      tabIndex={0}
      data-vscode-context={menu.list(commits[activeIndex])}
      aria-activedescendant={activeIndex >= first && activeIndex < last ? `commit-${active}` : undefined}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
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
              aria-selected={chosen.has(commit.oid)}
              aria-setsize={commits.length}
              aria-posinset={index + 1}
              className={`commit-row${rows ? '' : ' without-graph'}${matches && !matches.has(commit.oid) ? ' dimmed' : ''}${commit.oid === active && !chosen.has(commit.oid) ? ' active' : ''}`}
              style={{ top: index * ROW, height: ROW }}
              onClick={(event) => onRowClick(commit.oid, event)}
              // Shift and a click selects rows, and no text.
              onMouseDown={(event) => {
                if (!event.shiftKey) return;
                event.preventDefault();
                scroller.current!.focus();
              }}
              // So that it’s clear what the menu is about: several selected ones, or this one alone.
              onContextMenu={() => onSelect(chosen.size > 1 && chosen.has(commit.oid) ? moveTo(selection, commit.oid) : only(commit.oid))}
              data-vscode-context={menu.commit(commit)}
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
                    context={menu.label(ref)}
                  />
                ))}
                <span className="ellipsis">{commit.subject || '(no message)'}</span>
                {noted.has(commit.oid) && (
                  <span className="commit-noted" title="Has a note">
                    <Icon name="code:note" />
                    <span className="visually-hidden">Has a note</span>
                  </span>
                )}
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
  context,
}: {
  name: string;
  kind: Ref['kind'];
  current: boolean;
  lane: number;
  /** For the menu of a right click, where the label has one. */
  context?: string;
}) {
  const icon = kind === 'tag' ? 'code:tag' : kind === 'remote' ? 'remote' : current ? 'code:check' : 'branch';
  return (
    <span className={`ref ref-${current ? 'current' : kind}${name.length <= 8 ? ' ref-short' : ''}`} style={tone(lane)} title={name} data-vscode-context={context}>
      <Icon name={icon} />
      {current && <span className="visually-hidden">Current branch: </span>}
      <span className="ref-name">{name}</span>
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
