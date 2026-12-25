import { describe, expect, it } from 'vitest';
import type { SearchKind } from '../../src/shared/types';
import { TestRepo } from '../helpers/testRepo';

async function history() {
  const test = await TestRepo.create();
  await test.commitFile('src/login.ts', 'const secret = 1;\n', 'Add login');
  await test.commitFile('src/login.ts', 'const secret = 1;\nmore\n', 'Extend it');
  await test.git('mv', 'src/login.ts', 'src/signIn.ts');
  await test.git('commit', '--quiet', '-m', 'Rename [login] to 100%');
  await test.commitFile('src/signIn.ts', 'more\n', 'Drop a value');
  await test.git('switch', '--quiet', '-c', 'side');
  await test.git('-c', 'user.name=Zoë Login', 'commit', '--quiet', '--allow-empty', '-m', 'Nothing');
  await test.git('switch', '--quiet', 'main');
  const find = async (kind: SearchKind, query: string, limit = 50) =>
    (await test.repo.search(kind, query, limit)).commits.map((commit) => commit.subject);
  return { test, find };
}

describe('searching the whole history', () => {
  it('finds messages and authors on every branch, without regular expressions', async () => {
    const { test, find } = await history();
    expect((await find('message', 'LOGIN')).sort()).toEqual(['Add login', 'Nothing', 'Rename [login] to 100%']);
    expect(await find('message', '[login] to 100%')).toEqual(['Rename [login] to 100%']);
    expect(await find('message', '.*')).toEqual([]);
    const id = await test.git('rev-parse', 'side');
    expect(await find('message', id.slice(0, 7))).toEqual(['Nothing']);
    expect(await find('message', '--all')).toEqual([]);
  });

  it('finds where text came and went', async () => {
    const { find } = await history();
    expect(await find('text', 'secret = 1')).toEqual(['Drop a value', 'Add login']);
    expect(await find('text', 'secret')).toEqual(await find('text', 'secret = 1'));
    expect(await find('text', 'never there')).toEqual([]);
  });

  it('takes special characters in names literally', async () => {
    const test = await TestRepo.create();
    await test.commitFile('app/[page]/index.ts', '1\n', 'Add a page');
    await test.commitFile('app/page.ts', '1\n', 'Add another');
    const find = async (query: string) => (await test.repo.search('file', query, 9)).commits.map((commit) => commit.subject);
    expect(await find('[PAGE')).toEqual(['Add a page']);
    expect(await find('app\\[page]')).toEqual(['Add a page']);
    expect(await find('page')).toEqual(['Add another', 'Add a page']);
    for (const query of ['p?ge', 'p*e', '[p]age']) expect(await find(query)).toEqual([]);
  });

  it('follows a file through a rename', async () => {
    const { find } = await history();
    expect(await find('file', 'src/signIn.ts')).toEqual(['Drop a value', 'Rename [login] to 100%', 'Extend it', 'Add login']);
    expect(await find('file', '.\\src\\signIn.ts')).toHaveLength(4);
  });

  it('finds files by part of their name, folders, and files that are gone', async () => {
    const { find } = await history();
    expect(await find('file', 'SIGNIN')).toEqual(['Drop a value', 'Rename [login] to 100%']);
    expect(await find('file', 'src/')).toHaveLength(4);
    expect(await find('file', 'src/login.ts')).toContain('Add login');
    expect(await find('file', '[x]')).toEqual([]);
    expect(await find('file', '../outside')).toEqual([]);
  });

  it('says when there’s more, and stops when asked to', async () => {
    const { test } = await history();
    expect(await test.repo.search('file', 'src', 2)).toMatchObject({ commits: { length: 2 }, hasMore: true });
    const stop = new AbortController();
    const search = test.repo.search('text', 'secret', 5, stop.signal);
    stop.abort();
    await expect(search).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('finds nothing in a repository without commits', async () => {
    const test = await TestRepo.create({ commit: false });
    for (const kind of ['message', 'text', 'file'] as const) {
      expect(await test.repo.search(kind, 'x', 5)).toEqual({ commits: [], hasMore: false });
    }
  });
});
