import { describe, expect, it } from 'vitest';
import { visible } from '../../src/shared/visible';
import { TestRepo } from '../helpers/testRepo';

const NAME = 'feature\u202Egnp';
const branches = (test: TestRepo) => test.git('for-each-ref', '--format=%(refname)', 'refs/heads');

describe('a branch with a character that turns the text around', () => {
  it('is previewed with its real name, renamed and undone', async (context) => {
    const test = await TestRepo.create();
    // A branch is a file, so the file system has a say in its name.
    const created = await test.git('branch', NAME).then(
      () => true,
      () => false,
    );
    context.skip(!created, 'This file system refuses the name.');
    const before = await branches(test);

    const request = { type: 'renameBranch', from: NAME, to: 'feature' } as const;
    const planned = await test.plan(request);
    if (!planned.ok) throw new Error(planned.problem);
    // What’s sent to Git keeps the character. Only what’s shown gets a mark.
    expect(planned.plan.steps.flatMap((step) => step.args)).toContain(NAME);
    expect(visible(planned.plan.steps[0]!.command)).toContain('feature‹U+202E›gnp');

    await test.performOk(request);
    expect(await branches(test)).toBe('refs/heads/feature\nrefs/heads/main');
    await test.performOk({ type: 'undo' });
    expect(await branches(test)).toBe(before);
    expect(before).toContain(NAME);
  });
});
