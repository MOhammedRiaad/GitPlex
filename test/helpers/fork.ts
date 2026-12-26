import { TestRepo } from './testRepo';

export const updateFork = (more = {}) => ({ type: 'updateFork' as const, from: 'upstream', branch: 'main', push: true, ...more });
/** Someone’s project, a fork of it, and a clone of the fork that knows both. */
export async function makeFork() {
  const { local: author, remote: original } = await TestRepo.withRemote();
  const fork = await TestRepo.create({ bare: true });
  await author.git('push', '--quiet', fork.root, 'main');
  const mine = await TestRepo.create({ commit: false });
  await mine.git('remote', 'add', 'origin', fork.root);
  await mine.git('fetch', '--quiet', 'origin');
  await mine.git('switch', '--quiet', '--force-create', 'main', '--track', 'origin/main');
  await mine.git('remote', 'add', 'upstream', original.root);
  const release = async (file: string, content = `${file}\n`) => {
    const oid = await author.commitFile(file, content);
    await author.git('push', '--quiet');
    return oid;
  };
  const at = (test: TestRepo, name = 'main') => test.git('rev-parse', `refs/heads/${name}`);
  return { mine, fork, release, at };
}
