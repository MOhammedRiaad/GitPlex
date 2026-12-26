import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readTemplate } from '../../src/core/git/template';
import { temporaryFolder, TestRepo } from '../helpers/testRepo';

it('finds the template of the project, without the notes that Git leaves out', async () => {
  const test = await TestRepo.create();
  expect(await readTemplate(test.repo)).toBeNull();
  await test.write('.gitmessage', '\uFEFF# Say what you did\r\nWhat:\r\n\r\n# And why\r\n\r\nWhy:\r\n');
  expect(await readTemplate(test.repo)).toBe('What:\n\nWhy:');
  await test.write('.gitmessage', '# Only notes\n\n');
  expect(await readTemplate(test.repo)).toBeNull();
  await test.write('.gitmessage', 'x'.repeat(30_000));
  expect(await readTemplate(test.repo)).toBeNull();
});

it('prefers the one from the settings, wherever it is', async () => {
  const test = await TestRepo.create();
  await test.write('.gitmessage', 'Usual\n');
  await test.write('docs/message.txt', 'Set up\n');
  await test.git('config', 'commit.template', 'docs/message.txt');
  expect(await readTemplate(test.repo)).toBe('Set up');
  const file = join(await temporaryFolder(), 'mine.txt');
  await writeFile(file, 'Mine\n');
  await test.git('config', 'commit.template', file);
  expect(await readTemplate(test.repo)).toBe('Mine');
  await test.git('config', 'commit.template', join(test.root, 'gone.txt'));
  expect(await readTemplate(test.repo)).toBeNull();
  // A name inside the project has to stay inside it.
  await test.git('config', 'commit.template', '../outside.txt');
  await writeFile(join(test.root, '../outside.txt'), 'Outside\n');
  expect(await readTemplate(test.repo)).toBeNull();
});
