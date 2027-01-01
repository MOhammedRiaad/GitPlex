import { describe, expect, it } from 'vitest';
import type { CommitSummary } from '../../src/shared/types';
import { combineRequest } from '../../webview/src/lib/history';
import { combinedMessage, joinMessages } from '../../webview/src/lib/format';
import { commit, OID } from '../helpers/state';

// Newest first: 1 is the head, and 4 the oldest.
const line = (count: number, root = false): CommitSummary[] =>
  Array.from({ length: count }, (_, i) =>
    commit({ oid: OID(String(i + 1)), parents: root && i === count - 1 ? [] : [OID(String(i + 2))], subject: `Commit ${i + 1}` }),
  );
const request = (commits: CommitSummary[], ...chosen: string[]) => combineRequest(commits, new Set(chosen.map(OID)), 'Both');
const order = ({ items }: ReturnType<typeof combineRequest>) => items.map(({ commit: oid, action }) => `${action} ${oid[0]}`);

describe('the request that combines chosen commits', () => {
  it('puts the others right after the oldest, and keeps the rest in their order', () => {
    const result = request(line(5), '1', '3', '5');
    expect(order(result)).toEqual(['reword 5', 'fixup 3', 'fixup 1', 'pick 4', 'pick 2']);
    expect(result.base).toBe(OID('6'));
    expect(result.items[0]!.message).toBe('Both');
    expect(result.items.slice(1).every((item) => item.message === undefined)).toBe(true);
  });

  it('works for neighbours below the top', () => {
    expect(order(request(line(4), '3', '4'))).toEqual(['reword 4', 'fixup 3', 'pick 2', 'pick 1']);
  });

  it('works when the newest is among them', () => {
    expect(order(request(line(3), '1', '3'))).toEqual(['reword 3', 'fixup 1', 'pick 2']);
  });

  it('starts at the root for the first commit', () => {
    expect(request(line(3, true), '1', '3').base).toBeNull();
  });
});

describe('the proposed message', () => {
  it('lists the newer ones below the oldest, with whatever more they say', () => {
    expect(
      joinMessages({ subject: 'Oldest', body: 'Why.' }, [
        { subject: 'Next', body: 'First line.\n\nSecond line.' },
        { subject: '', body: '' },
      ]),
    ).toBe('Oldest\n\nWhy.\n\n- Next\n  First line.\n\n  Second line.\n- (no message)');
  });

  it('is the same as combining from here to now when nothing more is said', () => {
    const newestFirst = line(3);
    const oldest = { subject: 'Commit 3', body: 'Why.' };
    expect(joinMessages(oldest, [newestFirst[1]!, newestFirst[0]!])).toBe(combinedMessage(oldest, newestFirst));
    expect(combinedMessage(oldest, newestFirst)).toBe('Commit 3\n\nWhy.\n\n- Commit 2\n- Commit 1');
  });
});
