import { describe, expect, it } from 'vitest';
import { parseCheck } from '../../src/core/git/health';
import { planOperation } from '../../src/core/operations/planner';
import type { OperationRequest } from '../../src/shared/types';
import { context, OID } from '../helpers/state';

const BLOB = 'f719efd430d52bcfc8566a43b2eb655688d38871';
const FILE = '.git/objects/f7/19efd430d52bcfc8566a43b2eb655688d38871';
const PACK = '.git/objects/pack/pack-c8daadb5e6b446b77406a0a91d0f35693e74927a';
const fine = { missing: [], loose: [], packs: [], refs: [], index: false, shortcuts: false, harmless: 0, complete: true };

describe('parseCheck', () => {
  it('has nothing to say about a healthy project', () => {
    expect(parseCheck('', '')).toEqual({ ...fine, output: '' });
    // Before the first commit.
    expect(parseCheck('', 'notice: HEAD points to an unborn branch (main)\nnotice: No default references\n')).toMatchObject(fine);
  });

  it.each([
    [`${BLOB} (HEAD@{1798290760}:dir/b.txt)`, 'HEAD@{1798290760}', 'dir/b.txt'],
    [`${BLOB} (refs/heads/main~2:a: b (c).txt)`, 'refs/heads/main~2', 'a: b (c).txt'],
    [`${BLOB} (:a.txt)`, '', 'a.txt'],
    [`${BLOB} (C:/work/a: b/.git/index:a.txt)`, 'C:/work/a: b/.git/index', 'a.txt'],
    [`${BLOB} (/work/.git/worktrees/side/index:dir/a.txt)`, '/work/.git/worktrees/side/index', 'dir/a.txt'],
    [`${BLOB} (refs/heads/x/index:a.txt)`, 'refs/heads/x/index', 'a.txt'],
    [`${BLOB} (refs/heads/main^)`, 'refs/heads/main^', null],
    [BLOB, null, null],
  ])('finds out where %s belongs', (line, start, path) => {
    expect(parseCheck(`missing blob ${line}\n`, '').missing).toEqual([{ type: 'blob', oid: BLOB, start, path }]);
  });

  it.each([
    ['empty', `error: object file ${FILE} is empty\nerror: unable to mmap ${FILE}: No such file or directory\nerror: ${BLOB}: object corrupt or missing: ${FILE}`],
    ['cut off', `error: corrupt loose object '${BLOB}'\nerror: ${BLOB}: object corrupt or missing: ${FILE}`],
    ['another one', `error: 8510665149157c2bc901848c3e0b746954e9cbd9: hash-path mismatch, found at: ${FILE}`],
    ['another one, in Git 2.25', `error: hash mismatch for ${FILE} (expected ${BLOB})\nerror: ${BLOB}: object corrupt or missing: ${FILE}`],
    ['where Git stops', `fatal: loose object ${BLOB} (stored in ${FILE}) is corrupt`],
  ])('finds the damaged file that’s %s', (_what, stderr) => {
    expect(parseCheck('', stderr)).toMatchObject({ ...fine, loose: [FILE], complete: !stderr.startsWith('fatal') });
  });

  it('only takes files of the history for that', () => {
    expect(parseCheck('', 'error: object file /etc/passwd is empty\nerror: x: object corrupt or missing: .git/config')).toMatchObject(fine);
  });

  it.each([
    `error: ${PACK}.pack pack checksum mismatch`,
    `error: index CRC mismatch for object ${BLOB} from ${PACK}.pack at offset 141`,
    `error: cannot unpack ${BLOB} from ${PACK}.pack at offset 141`,
    `fatal: packed object ${BLOB} (stored in ${PACK}.pack) is corrupt`,
    `error: packed ${BLOB} from ${PACK}.pack is corrupt`,
    `error: Packfile index for ${PACK}.pack hash mismatch`,
    `error: packfile ${PACK}.pack index unavailable`,
    `error: index file ${PACK}.idx is too small`,
    `error: non-monotonic index ${PACK}.idx`,
    `error: reverse-index file ${PACK}.rev has unknown signature`,
    `error: unable to load rev-index for pack '${PACK}.pack'`,
  ])('finds the damaged pack in “%s”', (line) => {
    expect(parseCheck('', `${line}\n`).packs).toEqual([PACK]);
  });

  it('finds branches that lost their place', () => {
    const lines = ['error: refs/heads/main: badRefContent: ', `error: refs/heads/main: invalid sha1 pointer ${'0'.repeat(40)}`, `error: refs/tags/v1: invalid sha1 pointer ${BLOB}`, 'error: HEAD: invalid sha1 pointer 1'];
    expect(parseCheck('', lines.join('\n')).refs).toEqual(['refs/heads/main', 'refs/tags/v1']);
  });

  it.each(['fatal: .git/index: index file smaller than expected', 'error: bad signature 0x67617262\nfatal: index file corrupt', 'error: bad index file sha1 signature\nfatal: index file corrupt'])('finds a damaged list of staged files in “%s”', (stderr) => {
    expect(parseCheck('', stderr)).toMatchObject({ ...fine, index: true, complete: false });
  });

  it('counts what doesn’t hurt once', () => {
    const line = `error: HEAD: invalid reflog entry ${BLOB}\n`;
    expect(parseCheck('', `${line}${line}warning in commit ${BLOB}: missingEmail: x\n`)).toMatchObject({ ...fine, harmless: 2 });
  });
});

describe('a branch that lost its place', () => {
  it.each<OperationRequest>([
    { type: 'commit', message: 'x', amend: false, all: true },
    { type: 'stage', paths: ['a'] },
    { type: 'fetch' },
    { type: 'switch', branch: 'other' },
  ] as OperationRequest[])('stops $type', (request) => {
    expect(planOperation(request as never, context({ damaged: true, head: { ...context().state.head, oid: null } }))).toMatchObject({ ok: false, problem: expect.stringContaining('lost its place') });
  });
});

it('knows IDs of both lengths', () => {
  const long = 'a'.repeat(64);
  expect(parseCheck(`missing commit ${long}\nmissing tree ${OID('b')}\n`, '').missing.map(({ oid }) => oid)).toEqual([long, OID('b')]);
});
