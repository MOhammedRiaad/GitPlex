import { describe, expect, it } from 'vitest';
import { readChanges, readMention } from '../../src/core/git/whereabouts';
import { OID } from '../helpers/state';

describe('what a message says about another commit', () => {
  it.each([
    [`Revert "Fix"\n\nThis reverts commit ${OID('a')}.`, 'revert'],
    [`This reverts commit ${OID('a')}, reversing\nchanges made to ${OID('b')}.`, 'revert'],
    [`Fix\n\n(cherry picked from commit ${OID('a')})`, 'copy'],
    [`See ${OID('a')}`, null],
    [`This reverts commit ${OID('b')}.`, null],
    ['', null],
  ])('reads %j', (message, kind) => {
    expect(readMention(message, OID('a'))).toBe(kind);
  });
});

describe('what commits do', () => {
  it('leaves out where in the file it is, and keeps the rest', () => {
    const patch = (oid: string, line: number, content: string) =>
      `${oid}\ndiff --git a/a b/a\nindex ${OID('1')}..${oid} 100644\n--- a/a\n+++ b/a\n@@ -${line},2 +${line},2 @@ heading ${line}\n same\n-old\n+${content}\n`;
    const known = new Set([OID('a'), OID('b'), OID('c')]);
    const changes = readChanges(patch(OID('a'), 1, 'new') + patch(OID('b'), 90, 'new') + patch(OID('c'), 1, 'newer'), known);
    expect(changes.get(OID('a'))).toBe(changes.get(OID('b')));
    expect(changes.get(OID('a'))).not.toBe(changes.get(OID('c')));
    expect([...changes.keys()]).toEqual([...known]);
  });

  it('doesn’t take a line of a file for the next commit', () => {
    const changes = readChanges(`${OID('a')}\n${OID('b')}\n+x\n`, new Set([OID('a')]));
    expect(changes.get(OID('a'))).toBe(`${OID('b')}\n+x`);
  });
});
