import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  parseGitVersion,
  parseLog,
  parseNameStatus,
  parseRawDiff,
  parseRefs,
  parseStashes,
  parseStatus,
  versionAtLeast,
} from '../../src/core/git/parsers';

const z = (...records: string[]) => records.map((record) => record + '\0').join('');
const HASH = 'a'.repeat(40);
const ordinary = (xy: string, path: string, sub = 'N...') =>
  `1 ${xy} ${sub} 100644 100644 100644 ${HASH} ${HASH} ${path}`;

const OID1 = '1'.repeat(40);
const OID2 = '2'.repeat(40);

describe('parseStashes', () => {
  it('reads names and branches, and keeps the original text', () => {
    const output = [OID1, '1700000000', 'On feature/a: Fix: the cart', OID2, '1700000001', 'WIP on main: 1a2b3c4 Subject', ''];
    expect(parseStashes(output.join('\0'))).toEqual([
      { oid: OID1, date: 1700000000, message: 'On feature/a: Fix: the cart', branch: 'feature/a', name: 'Fix: the cart' },
      { oid: OID2, date: 1700000001, message: 'WIP on main: 1a2b3c4 Subject', branch: 'main', name: null },
    ]);
  });

  it('copes with a detached HEAD, custom text and nothing at all', () => {
    const only = (message: string) => parseStashes([OID1, '1', message, ''].join('\0'))[0];
    expect(only('WIP on (no branch): 1a2b3c4 Subject')).toMatchObject({ branch: null, name: null });
    expect(only('made by a script')).toMatchObject({ branch: null, name: 'made by a script' });
    expect(only('')).toMatchObject({ branch: null, name: null });
    expect(parseStashes('')).toEqual([]);
  });
});

describe('conflict kinds', () => {
  it.each([
    ['UU', 'both-changed'],
    ['AA', 'both-added'],
    ['DD', 'both-deleted'],
    ['AU', 'added-here'],
    ['UA', 'added-there'],
    ['DU', 'deleted-here'],
    ['UD', 'deleted-there'],
  ])('reads %s as %s', (code, conflict) => {
    const record = `u ${code} N... 100644 100644 100644 100644 ${OID1} ${OID1} ${OID1} my file.txt\0`;
    expect(parseStatus(record).conflicted).toEqual([{ path: 'my file.txt', kind: 'conflicted', conflict }]);
  });
});

describe('parseStatus', () => {
  it('reads the branch, upstream and distance', () => {
    const { head } = parseStatus(
      z(`# branch.oid ${HASH}`, '# branch.head feature/login', '# branch.upstream origin/feature/login', '# branch.ab +2 -3'),
    );
    expect(head).toEqual({
      branch: 'feature/login',
      oid: HASH,
      upstream: 'origin/feature/login',
      ahead: 2,
      behind: 3,
      upstreamGone: false,
    });
  });

  it('recognises a repository without commits', () => {
    const { head } = parseStatus(z('# branch.oid (initial)', '# branch.head main'));
    expect(head).toMatchObject({ oid: null, branch: 'main', upstreamGone: false });
  });

  it('recognises a detached HEAD', () => {
    expect(parseStatus(z(`# branch.oid ${HASH}`, '# branch.head (detached)')).head.branch).toBeNull();
  });

  it('recognises an upstream that was deleted', () => {
    const { head } = parseStatus(z(`# branch.oid ${HASH}`, '# branch.head x', '# branch.upstream origin/x'));
    expect(head.upstreamGone).toBe(true);
  });

  it('lists a file as staged, unstaged or both', () => {
    const status = parseStatus(z(ordinary('M.', 'a'), ordinary('.D', 'b'), ordinary('AM', 'c'), ordinary('.T', 'd')));
    expect(status.staged).toEqual([
      { path: 'a', kind: 'modified' },
      { path: 'c', kind: 'added' },
    ]);
    expect(status.unstaged).toEqual([
      { path: 'b', kind: 'deleted' },
      { path: 'c', kind: 'modified' },
      { path: 'd', kind: 'typechange' },
    ]);
  });

  it('keeps the old path of a rename, and doesn’t mistake it for a record', () => {
    const status = parseStatus(
      z(`2 R. N... 100644 100644 100644 ${HASH} ${HASH} R100 new name.txt`, '1 old name.txt', '? extra'),
    );
    expect(status.staged).toEqual([{ path: 'new name.txt', origPath: '1 old name.txt', kind: 'renamed' }]);
    expect(status.unstaged).toEqual([{ path: 'extra', kind: 'untracked' }]);
  });

  it('gives the old path only to the renamed side', () => {
    const status = parseStatus(z(`2 RM N... 100644 100644 100644 ${HASH} ${HASH} R090 new`, 'old'));
    expect(status.unstaged).toEqual([{ path: 'new', kind: 'modified' }]);
  });

  it('lists conflicts separately', () => {
    const status = parseStatus(z(`u UU N... 100644 100644 100644 100644 ${HASH} ${HASH} ${HASH} dir/my file.txt`));
    expect(status).toMatchObject({ staged: [], unstaged: [], conflicted: [{ path: 'dir/my file.txt' }] });
  });

  it('marks submodules', () => {
    expect(parseStatus(z(ordinary('.M', 'lib', 'SC..'))).unstaged[0]).toMatchObject({ submodule: true });
  });

  it('keeps any file name intact', async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 1 }).filter((s) => !s.includes('\0')), (path) => {
        const status = parseStatus(z(ordinary('M.', path), `? ${path}`));
        expect(status.staged[0]?.path).toBe(path);
        expect(status.unstaged[0]?.path).toBe(path);
      }),
    );
  });

  it('returns nothing for empty output', () => {
    expect(parseStatus('')).toMatchObject({ staged: [], unstaged: [], conflicted: [] });
  });
});

describe('parseRefs', () => {
  const line = (...fields: string[]) => fields.join('\0');

  it('reads local branches with their upstream', () => {
    const refs = parseRefs(
      line('refs/heads/main', HASH, '', 'commit', '', '', 'origin/main', 'ahead 2, behind 1', '*') + '\n',
    );
    expect(refs).toEqual([
      {
        kind: 'local',
        name: 'main',
        fullName: 'refs/heads/main',
        oid: HASH,
        upstream: 'origin/main',
        upstreamGone: false,
        ahead: 2,
        behind: 1,
        isHead: true,
      },
    ]);
  });

  it('notices a deleted upstream', () => {
    const [ref] = parseRefs(line('refs/heads/x', HASH, '', 'commit', '', '', 'origin/x', 'gone', ' '));
    expect(ref).toMatchObject({ upstreamGone: true, ahead: 0, behind: 0 });
  });

  it('resolves annotated tags to their commit', () => {
    const peeled = 'b'.repeat(40);
    expect(parseRefs(line('refs/tags/v1', HASH, peeled, 'tag', 'commit', '', '', '', ' '))[0]).toMatchObject({
      kind: 'tag',
      oid: peeled,
    });
  });

  it('skips remote HEAD pointers, tags of other objects and unknown refs', () => {
    const output = [
      line('refs/remotes/origin/HEAD', HASH, '', 'commit', '', 'refs/remotes/origin/main', '', '', ' '),
      line('refs/tags/blob', HASH, '', 'blob', '', '', '', '', ' '),
      line('refs/notes/commits', HASH, '', 'commit', '', '', '', '', ' '),
    ].join('\n');
    expect(parseRefs(output)).toEqual([]);
  });
});

describe('parseLog', () => {
  it('reads commits, including merges, first commits and empty subjects', () => {
    const output = z('c', 'a b', 'Ada', 'ada@x', '3', 'Merge') + z('a', '', 'Bob', 'b@x', '1', '');
    expect(parseLog(output)).toEqual([
      { oid: 'c', parents: ['a', 'b'], author: 'Ada', email: 'ada@x', date: 3, subject: 'Merge' },
      { oid: 'a', parents: [], author: 'Bob', email: 'b@x', date: 1, subject: '' },
    ]);
  });

  it('accepts output with or without a final separator', () => {
    const withEnd = z('a', '', 'A', 'e', '1', 's');
    expect(parseLog(withEnd)).toEqual(parseLog(withEnd.slice(0, -1)));
  });

  it('returns nothing for empty output', () => {
    expect(parseLog('')).toEqual([]);
  });
});

describe('parseNameStatus', () => {
  it('reads changes, renames and copies', () => {
    expect(parseNameStatus(z('M', 'a', 'R087', 'old', 'new', 'C100', 'from', 'to', 'D', 'gone'))).toEqual([
      { path: 'a', kind: 'modified' },
      { path: 'new', origPath: 'old', kind: 'renamed' },
      { path: 'to', origPath: 'from', kind: 'copied' },
      { path: 'gone', kind: 'deleted' },
    ]);
  });

  it('returns nothing for empty output', () => {
    expect(parseNameStatus('')).toEqual([]);
  });
});

describe('parseRawDiff', () => {
  it('reads modes on both sides and the new object', () => {
    const zero = '0'.repeat(40);
    expect(parseRawDiff(z(`:100644 000000 ${HASH} ${zero} D`, 'a b', `:000000 100755 ${zero} ${HASH} A`, 'c'))).toEqual([
      { path: 'a b', oldMode: '100644', mode: '000000', oid: zero },
      { path: 'c', oldMode: '000000', mode: '100755', oid: HASH },
    ]);
  });
});

describe('Git versions', () => {
  it.each([
    ['git version 2.56.1.windows.2', [2, 56, 1]],
    ['git version 2.39.5 (Apple Git-154)', [2, 39, 5]],
    ['git version 3.0', [3, 0, 0]],
    ['nonsense', [0, 0, 0]],
  ])('reads %s', (text, expected) => {
    expect(parseGitVersion(text)).toEqual(expected);
  });

  it.each([
    [[2, 38, 0], 2, 38, true],
    [[2, 37, 9], 2, 38, false],
    [[3, 0, 0], 2, 38, true],
    [[1, 99, 0], 2, 0, false],
  ])('compares %j with %i.%i', (version, major, minor, expected) => {
    expect(versionAtLeast(version, major, minor)).toBe(expected);
  });
});
