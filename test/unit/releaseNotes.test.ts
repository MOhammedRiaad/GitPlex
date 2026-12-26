import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildNotes, type NoteCommit, notesText, takenBack } from '../../src/shared/releaseNotes';
import { OID } from '../helpers/state';

const make = (oid: string, message: string, author = 'Ada'): NoteCommit => ({ oid: OID(oid), message, author });
const brief = (commits: NoteCommit[]) => Object.fromEntries(buildNotes(commits).groups.map(({ title, items }) => [title, items.map(({ text }) => text)]));

describe('release notes', () => {
  it('sort commits by the words that many projects start them with', () => {
    const groups = brief([
      make('1', 'feat(login): remember me'),
      make('2', 'fix: don’t crash\n\nLong story'),
      make('3', 'chore: update tools'),
      make('4', 'FEAT!: drop old files'),
      make('5', 'refactor: rename\n\nBREAKING CHANGE: the setting has another name'),
      make('6', 'Say hello'),
      make('7', 'note: this isn’t one of the words'),
      make('8', 'perf: load faster'),
      make('9', 'docs: explain it'),
    ]);
    expect(groups).toEqual({
      'Changes that need your attention': ['Drop old files', 'Rename'],
      New: ['login: remember me'],
      Fixed: ['Don’t crash'],
      Faster: ['Load faster'],
      'Other changes': ['Say hello', 'note: this isn’t one of the words'],
      Documentation: ['Explain it'],
      'Behind the scenes': ['Update tools'],
    });
    expect(Object.keys(groups)[0]).toBe('Changes that need your attention');
  });

  it('stay one list when a project doesn’t write messages like that', () => {
    expect(brief([make('1', 'One'), make('2', 'Two'), make('3', 'fix: three'), make('4', '  \n')])).toEqual({ 'Other changes': ['One', 'Two', 'Three', '(no message)'] });
  });

  it('leave out what was taken back, unless that was taken back too', () => {
    const [fix, revert, again] = [make('1', 'Fix'), make('2', `Revert "Fix"\n\nThis reverts commit ${OID('1')}.`), make('3', `Reapply "Fix"\n\nThis reverts commit ${OID('2')}.`)];
    expect(buildNotes([revert, fix])).toEqual({ groups: [], people: [], takenBack: 2 });
    expect(brief([again, revert, fix])).toEqual({ 'Other changes': ['Fix'] });
    // The commit it reverts is in an older version, so this is news.
    expect(brief([revert])).toEqual({ 'Other changes': ['Revert "Fix"'] });
  });

  it('name everyone once, co-authors too', () => {
    const { people } = buildNotes([make('1', 'One\n\nCo-authored-by: Émile <e@x>\nCo-Authored-By: Ada <a@x>'), make('2', 'Two', 'Bo'), make('3', 'Three', 'Bo')]);
    expect(people).toEqual(['Ada', 'Bo', 'Émile']);
  });

  it('become Markdown or plain text', () => {
    const notes = buildNotes([make('1', 'feat: one'), make('2', 'fix: two', 'Bo')]);
    expect(notesText(notes, { markdown: true, names: true })).toBe('### New\n\n- One (Ada)\n\n### Fixed\n\n- Two (Bo)\n\nThanks to Ada and Bo.');
    expect(notesText(notes, { markdown: false, names: false })).toBe('New:\n- One\n\nFixed:\n- Two');
    expect(notesText(buildNotes([make('1', 'One')]), { markdown: true, names: true })).toBe('- One (Ada)\n\nThanks to Ada.');
    expect(notesText({ groups: [], people: [] }, { markdown: true, names: true })).toBe('');
  });

  it('never lose or repeat a commit', async () => {
    const message = fc.oneof(fc.string(), fc.constantFrom('feat: a', 'fix(x): b', 'chore!: c', 'Plain'), fc.nat(12).map((n) => `Revert\n\nThis reverts commit ${n.toString(16).padStart(40, '0')}.`));
    await fc.assert(
      fc.property(fc.array(message, { maxLength: 12 }), (messages) => {
        const commits = messages.map((text, index) => ({ oid: index.toString(16).padStart(40, '0'), author: 'A', message: text }));
        const { groups, takenBack: left } = buildNotes(commits);
        const listed = groups.flatMap(({ items }) => items.map(({ oid }) => oid));
        expect(new Set(listed).size).toBe(listed.length);
        expect(listed.length + left).toBe(commits.length);
        expect(listed.filter((oid) => takenBack(commits).has(oid))).toEqual([]);
        expect(groups.every(({ items }) => items.every(({ text }) => text !== '' && !text.includes('\n')))).toBe(true);
      }),
    );
  });
});
