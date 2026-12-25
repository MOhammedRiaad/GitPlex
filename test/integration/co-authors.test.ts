import { describe, expect, it } from 'vitest';
import { readPeople } from '../../src/core/git/people';
import { roundTrip } from '../helpers/roundTrip';
import { TestRepo } from '../helpers/testRepo';

const ada = { name: 'Ada', email: 'ada@example.com' };
const zoe = { name: 'Zoë O’Neil', email: 'zoe@example.com' };
const trailers = (test: TestRepo) => test.git('log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)');

describe('naming co-authors', () => {
  it('writes them so that Git finds them', async () => {
    const test = await TestRepo.create();
    await test.write('a.txt', '1\n');
    await roundTrip(test, { type: 'commit', message: 'Add a\n\nTogether.', amend: false, all: true, coAuthors: [ada, zoe] });
    expect((await trailers(test)).trim()).toBe('Ada <ada@example.com>\nZoë O’Neil <zoe@example.com>');
    expect(await test.git('log', '-1', '--format=%B')).toBe('Add a\n\nTogether.\n\nCo-authored-by: Ada <ada@example.com>\nCo-authored-by: Zoë O’Neil <zoe@example.com>');
  });

  it('adds them to the message that’s there when amending without a new one', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', '1\n', 'Work\n\nBody\n\nSigned-off-by: Me <me@x.org>');
    const amend = { type: 'commit' as const, message: '', amend: true, all: false };
    await test.performOk({ ...amend, coAuthors: [ada] });
    await test.performOk({ ...amend, coAuthors: [ada, zoe] });
    expect(await test.git('log', '-1', '--format=%B')).toBe(
      'Work\n\nBody\n\nSigned-off-by: Me <me@x.org>\nCo-authored-by: Ada <ada@example.com>\nCo-authored-by: Zoë O’Neil <zoe@example.com>',
    );
  });

  it('suggests who made commits, the most active first, but not you', async () => {
    const test = await TestRepo.create();
    const commit = (author: string) => test.git('commit', '--quiet', '--allow-empty', `--author=${author}`, '-m', 'x');
    expect(await readPeople(test.repo)).toEqual([]);
    await commit('Old Name <zoe@example.com>');
    await commit('Ada <ada@example.com>');
    await commit('Ada <ada@example.com>');
    await commit('Ada <ada@example.com>');
    await test.git('switch', '--quiet', '-c', 'side');
    await commit('Zoë O’Neil <Zoe@example.com>');
    await test.git('switch', '--quiet', 'main');
    expect(await readPeople(test.repo)).toEqual([ada, { name: 'Zoë O’Neil', email: 'Zoe@example.com' }]);
    expect(await readPeople((await TestRepo.create({ commit: false })).repo)).toEqual([]);
  });
});
