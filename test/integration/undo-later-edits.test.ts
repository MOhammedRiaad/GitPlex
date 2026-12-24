import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TestRepo } from '../helpers/testRepo';

describe('edits made after the action', () => {
  it('survive when the action didn’t touch those files', async () => {
    const test = await TestRepo.create();
    await test.write('a.txt', 'a');
    await test.performOk({ type: 'commit', message: 'A', amend: false, all: true });
    await test.write('README.md', 'edited since\n');
    await test.write('later.txt', 'new since\n');
    await test.git('add', 'later.txt');
    await test.performOk({ type: 'undo' });
    expect(await test.read('README.md')).toBe('edited since\n');
    const { staged, unstaged } = await test.repo.status();
    expect(staged.map((f) => f.path)).toEqual(['later.txt']);
    expect(unstaged.map((f) => f.path).sort()).toEqual(['README.md', 'a.txt']);
  });

  it('are pointed out before undo replaces them, and can be brought back', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'first edit\n');
    await test.performOk({ type: 'discard', paths: ['README.md'] });
    await test.write('README.md', 'second edit\n');
    const planned = await test.plan({ type: 'undo' });
    expect(planned).toMatchObject({ ok: true, plan: { risk: 'danger' } });
    expect(planned.ok && planned.plan.warnings[0]).toContain('README.md');
    await test.performOk({ type: 'undo' });
    expect(await test.read('README.md')).toBe('first edit\n');
    await test.performOk({ type: 'redo' });
    expect(await test.read('README.md')).toBe('second edit\n');
  });

  it('are noticed even when the size and time look the same', async () => {
    const test = await TestRepo.create();
    await test.commitFile('same.txt', 'aaaa');
    await test.write('same.txt', 'bbbb');
    await test.performOk({ type: 'discard', paths: ['same.txt'] });
    await writeFile(join(test.root, 'same.txt'), 'cccc');
    expect(await test.plan({ type: 'undo' })).toMatchObject({ plan: { risk: 'danger' } });
  });

  it('block redo instead of being replaced', async () => {
    const test = await TestRepo.create();
    await test.write('README.md', 'edit\n');
    await test.performOk({ type: 'discard', paths: ['README.md'] });
    await test.performOk({ type: 'undo' });
    await test.write('README.md', 'another edit\n');
    expect(await test.plan({ type: 'redo' })).toMatchObject({ ok: false });
    expect(await test.read('README.md')).toBe('another edit\n');
  });

  it('include ignored files that are in the way', async () => {
    const test = await TestRepo.create();
    await test.write('out.log', 'old');
    await test.performOk({ type: 'discard', paths: ['out.log'] });
    await test.write('.git/info/exclude', '*.log\n');
    await test.write('out.log', 'precious');
    const planned = await test.plan({ type: 'undo' });
    expect(planned).toMatchObject({ ok: true, plan: { risk: 'danger' } });
  });
});
