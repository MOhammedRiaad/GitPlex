import { TestRepo } from './testRepo';

/** Eight commits on main, where `broken` is the number of the one that broke app.txt. IDs start at 0. */
export async function brokenHistory(broken = 5): Promise<{ test: TestRepo; commits: string[] }> {
  const test = await TestRepo.create();
  const commits: string[] = [];
  for (let number = 0; number < 8; number++) {
    await test.write('app.txt', `${number < broken ? 'works' : 'broken'}\n${number}\n`);
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', `Change ${number}`);
    commits.push(await test.git('rev-parse', 'HEAD'));
  }
  return { test, commits };
}
