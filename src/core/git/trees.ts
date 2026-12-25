import { parseRawDiff, type TreeChange } from './parsers';
import type { Repository } from './repository';
import { assertSafeRef } from './safePath';

/** File modes that Git uses in trees. */
export const ABSENT = '000000';
export const SUBMODULE = '160000';

export async function diffTrees(repo: Repository, from: string, to: string): Promise<TreeChange[]> {
  if (from === to) return [];
  assertSafeRef(from, 'tree');
  assertSafeRef(to, 'tree');
  const { stdout } = await repo.read(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to, '--']);
  return parseRawDiff(stdout);
}
