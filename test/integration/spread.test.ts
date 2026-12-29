import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { neighbours, refusal, stage } from '../helpers/spread';
import { TestRepo } from '../helpers/testRepo';

const request = { type: 'spreadChanges', pushed: false } as const;

describe('spreading changes over commits', () => {
  it('puts lines next to each other into the right commits', async () => {
    const test = await neighbours();
    await test.git('config', 'user.name', 'Somebody else');
    const people = await test.git('log', '--format=%an %ae %at %cn %ce %ct %s');
    await stage(test, 'a.txt', 'ONE\nTWO\nTHREE\n');
    await test.write('a.txt', 'ONE\nTWO\nTHREE\nnot staged\n');
    const planned = await test.plan(request);
    expect(planned).toMatchObject({
      plan: {
        warnings: [],
        groups: { items: [
          { title: 'Three', detail: 'a.txt', lines: ['a.txt', '-three', '+THREE'] },
          { title: 'Two', detail: 'a.txt', lines: ['a.txt', '-two', '+TWO'] },
          { title: 'One', detail: 'a.txt', lines: ['a.txt', '-one', '+ONE'] },
        ] },
      },
    });
    await roundTrip(test, request);
    expect(await test.git('show', 'HEAD~2:a.txt')).toBe('ONE');
    expect(await test.git('show', 'HEAD~1:a.txt')).toBe('ONE\nTWO');
    expect(await test.git('show', 'HEAD:a.txt')).toBe('ONE\nTWO\nTHREE');
    expect(await test.git('diff', '--cached')).toBe('');
    expect(await test.read('a.txt')).toBe('ONE\nTWO\nTHREE\nnot staged\n');
    expect(await test.git('log', '--format=%an %ae %at %cn %ce %ct %s')).toBe(people);
    expect(await test.git('for-each-ref', 'refs/gitplex-work')).toBe('');
    await test.git('fsck', '--strict');
  });

  it('leaves what fits nowhere', async () => {
    const { local } = await TestRepo.withRemote();
    await local.commitFile('mine.txt', 'mine\n', 'Mine');
    await local.git('mv', 'README.md', 'moved.md');
    await stage(local, 'mine.txt', 'Mine\n');
    await stage(local, 'new.txt', 'new\n');
    expect(await local.plan(request)).toMatchObject({ plan: { warnings: [expect.stringContaining('new.txt')] } });
    await roundTrip(local, request);
    expect(await local.git('show', 'HEAD:mine.txt')).toBe('Mine');
    expect((await local.git('diff', '--cached', '--name-status', '--no-renames')).split('\n')).toEqual(['D\tREADME.md', 'A\tmoved.md', 'A\tnew.txt']);
  });

  it('puts lines that go away and new ones where they belong', async () => {
    const test = await TestRepo.create();
    await test.commitFile('a.txt', 'a\nb\nc\nd\n', 'One');
    await test.commitFile('a.txt', 'a\nb\nb2\nc\nd\n', 'Two');
    await stage(test, 'a.txt', 'a\nafter a\nc\nd\nend\n');
    await roundTrip(test, request);
    // The change in the middle replaces two lines by one, so it goes to the newer commit as a whole.
    expect(await test.git('show', 'HEAD~1:a.txt')).toBe('a\nb\nc\nd\nend');
    expect(await test.git('show', 'HEAD:a.txt')).toBe('a\nafter a\nc\nd\nend');
  });

  it('keeps a commit that has nothing left in it', async () => {
    const test = await neighbours();
    await stage(test, 'a.txt', 'one\ntwo\n');
    await roundTrip(test, request);
    expect(await test.git('log', '--format=%s')).toBe('Three\nTwo\nOne\nInitial commit');
    expect(await test.git('diff', 'HEAD~1', 'HEAD')).toBe('');
  });

  it('leaves the part of a file that’s older', async () => {
    const { local } = await TestRepo.withRemote();
    await local.commitFile('README.md', 'hello\nmiddle\nmine\n', 'Mine');
    await stage(local, 'README.md', 'HELLO\nmiddle\nMINE\n');
    await roundTrip(local, request);
    expect(await local.git('show', 'HEAD:README.md')).toBe('hello\nmiddle\nMINE');
    expect(await local.git('show', ':README.md')).toBe('HELLO\nmiddle\nMINE');
  });

  it('only changes commits on a remote when asked to', async () => {
    const { local } = await TestRepo.withRemote();
    await stage(local, 'README.md', 'HELLO\n');
    expect(await local.plan(request)).toMatchObject(refusal('already on a remote'));
    expect(await local.plan({ ...request, pushed: true })).toMatchObject({ plan: { warnings: [expect.any(String)] } });
    await roundTrip(local, { ...request, pushed: true });
    expect(await local.git('show', 'HEAD:README.md')).toBe('HELLO');
    expect(await local.git('rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('never changes the main branch from another one', async () => {
    const { local } = await TestRepo.withRemote();
    await local.git('switch', '--quiet', '-c', 'work');
    await stage(local, 'README.md', 'HELLO\n');
    expect(await local.plan({ ...request, pushed: true })).toMatchObject({ ok: false });
  });
});
