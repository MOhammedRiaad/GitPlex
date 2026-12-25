import { describe, expect, it } from 'vitest';
import { roundTrip } from '../helpers/roundTrip';
import { hasLfs } from '../helpers/lfs';
import { TestRepo } from '../helpers/testRepo';

describe.skipIf(!hasLfs)('undo with files in Git LFS', () => {
  it('puts back the real content, and not the pointer', async () => {
    const test = await TestRepo.create();
    await test.git('lfs', 'install', '--local');
    await test.git('lfs', 'track', '*.bin');
    await test.write('big.bin', 'one\0');
    await test.git('add', '--all');
    await test.git('commit', '--quiet', '-m', 'Add a big file');
    expect(await test.git('show', 'HEAD:big.bin')).toContain('git-lfs');
    await test.write('big.bin', 'two\0');
    await test.write('other.bin', 'new\0');
    await roundTrip(test, { type: 'discard', paths: ['big.bin', 'other.bin'] });
    await test.write('big.bin', 'two\0');
    await roundTrip(test, { type: 'commit', message: 'Change it', amend: false, all: true });
    expect(await test.read('big.bin')).toBe('two\0');
  });
});
