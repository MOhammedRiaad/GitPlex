import * as fc from 'fast-check';
import { expect } from 'vitest';
import { TestRepo } from './testRepo';

export const numRuns = Number(process.env['GITPLEX_RANDOM_RUNS'] ?? 5);
export const edit = fc.record({ file: fc.constantFrom('a.txt', 'folder/b.txt'), at: fc.nat(20), remove: fc.nat(2), add: fc.nat(3) });
export const history = fc.array(fc.array(edit, { minLength: 1, maxLength: 3 }), { minLength: 2, maxLength: 5 });

/** Builds commits out of edits. `text` names each new line. */
export async function build(commits: { file: string; at: number; remove: number; add: number }[][], text: (count: number) => string) {
  const test = await TestRepo.create();
  await test.git('config', 'core.autocrlf', 'false');
  const files = new Map([['a.txt', ['a start\n']], ['folder/b.txt', ['b start\n']]]);
  let count = 0;
  const save = async (message: string) => {
    for (const [path, lines] of files) await test.write(path, lines.join(''));
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '--allow-empty', '-m', message);
  };
  await save('Start');
  for (const [index, edits] of commits.entries()) {
    for (const { file, at, remove, add } of edits) {
      const lines = files.get(file)!;
      lines.splice(Math.min(at, lines.length), remove, ...Array.from({ length: add }, () => `${text(count++)}\n`));
    }
    await save(`Commit ${index}`);
  }
  return { test, files };
}

export const contents = async (test: TestRepo, revision: string, path: string) => (await test.repo.readBuffer(['cat-file', 'blob', `${revision}:${path}`])).toString();

/** Three commits that each write a line right next to the others, which a rebase can’t handle. */
export async function neighbours() {
  const test = await TestRepo.create();
  await test.commitFile('a.txt', 'one\n', 'One');
  await test.commitFile('a.txt', 'one\ntwo\n', 'Two');
  await test.commitFile('a.txt', 'one\ntwo\nthree\n', 'Three');
  return test;
}
export const stage = async (test: TestRepo, path: string, content: string | Buffer) => {
  await test.write(path, content);
  await test.git('add', '--', path);
};
export const refusal = (problem: string) => ({ ok: false, problem: expect.stringContaining(problem) });
