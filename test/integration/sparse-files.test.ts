import { expect, it } from 'vitest';
import { gitSupports } from '../helpers/gitVersion';
import { roundTrip } from '../helpers/roundTrip';
import { sparseRepo } from '../helpers/special';

/** A changed and a new file on disk, outside the folders that were chosen. */
async function outside() {
  const test = await sparseRepo();
  await test.write('docs/guide.txt', 'edited\n');
  await test.write('docs/new.txt', 'new\n');
  return test;
}
const both = ['docs/guide.txt', 'docs/new.txt'];

/** Older versions don’t notice changes in files that they keep off disk. */
const noticed = gitSupports(2, 34);

it.runIf(noticed)('stages and unstages files outside the chosen folders', async () => {
  const test = await outside();
  await test.performOk({ type: 'stage', paths: both });
  expect(await test.git('status', '--porcelain')).toBe('M  docs/guide.txt\nA  docs/new.txt');
  await test.performOk({ type: 'unstage', paths: both });
  expect(await test.git('status', '--porcelain')).toBe(' M docs/guide.txt\n?? docs/new.txt');
  expect(await test.read('docs/guide.txt')).toBe('edited\n');
});

it.runIf(noticed)('commits everything there too, and undoes it', async () => {
  const test = await outside();
  await roundTrip(test, { type: 'commit', message: 'All of it', amend: false, all: true });
  expect(await test.git('status', '--porcelain')).toBe('');
  expect(await test.git('show', 'HEAD:docs/guide.txt')).toBe('edited');
});

it('discards changes there, and brings them back', async () => {
  const test = await outside();
  await roundTrip(test, { type: 'discard', paths: both });
});

it('stashes changes there, and brings them back', async () => {
  const test = await outside();
  await roundTrip(test, { type: 'stash', message: '', untracked: true });
});

it.runIf(noticed)('stages single lines there', async () => {
  const test = await outside();
  for (const path of both) {
    const diff = await test.service.fileDiff(path, 'unstaged');
    if (diff.status !== 'lines') throw new Error(diff.status);
    const added = diff.hunks.flatMap((hunk) => hunk.lines).findIndex((line) => line.kind === 'added');
    await test.performOk({ type: 'stageLines', path, diff: diff.id, lines: [added] });
  }
  expect(await test.git('show', ':docs/guide.txt')).toBe('docs/guide.txt\nedited');
  expect(await test.git('show', ':docs/new.txt')).toBe('new');
});
