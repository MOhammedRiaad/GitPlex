import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, onTestFinished } from 'vitest';
import { Repository } from '../../src/core/git/repository';
import { GitRunner } from '../../src/core/git/runner';
import { OperationService } from '../../src/core/operations/service';
import type { OperationRequest, OperationResult } from '../../src/shared/types';

export const MAX_FILE_SIZE = 64 * 1024;

export async function temporaryFolder(): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'gitplex-test-')));
  onTestFinished(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return folder;
}

/** Git before 2.28 can’t be told the name of the first branch. */
export async function createRepository(runner: GitRunner, folder: string, options: string[] = []): Promise<void> {
  await runner.run(folder, ['init', '--quiet', ...options]);
  await runner.run(folder, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
}

let template: Promise<string> | undefined;

/** A repository with one commit, built once per test file and copied, which is much faster than Git. */
function templateFolder(): Promise<string> {
  template ??= (async () => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), 'gitplex-template-')));
    const runner = new GitRunner();
    await createRepository(runner, folder);
    await writeFile(join(folder, 'README.md'), 'hello\n');
    await runner.run(folder, ['add', '--all']);
    await runner.run(folder, ['commit', '--quiet', '-m', 'Initial commit']);
    return folder;
  })();
  return template;
}

afterAll(async () => {
  if (template) await rm(await template, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A real repository in a temporary folder, removed when the test ends. */
export class TestRepo {
  readonly runner = new GitRunner();
  repo!: Repository;
  service!: OperationService;

  private constructor(readonly root: string) {}

  static async create(options: { commit?: boolean; bare?: boolean } = {}): Promise<TestRepo> {
    const test = new TestRepo(join(await temporaryFolder(), 'project'));
    if (options.bare || options.commit === false) {
      await mkdir(test.root);
      await createRepository(test.runner, test.root, options.bare ? ['--bare'] : []);
    } else {
      await cp(await templateFolder(), test.root, { recursive: true, preserveTimestamps: true });
    }
    if (!options.bare) await test.open();
    return test;
  }

  /** Opens a repository that’s already there. */
  static async at(root: string): Promise<TestRepo> {
    const test = new TestRepo(root);
    await test.open();
    return test;
  }

  static async clone(source: TestRepo): Promise<TestRepo> {
    const parent = await temporaryFolder();
    const test = new TestRepo(join(parent, 'clone'));
    await test.runner.run(parent, ['clone', '--quiet', source.root, test.root]);
    await test.open();
    return test;
  }

  /** A clone with one pushed commit, and the bare repository it pushes to. */
  static async withRemote(): Promise<{ local: TestRepo; remote: TestRepo }> {
    const remote = await TestRepo.create({ bare: true });
    const local = await TestRepo.create();
    await local.git('remote', 'add', 'origin', remote.root);
    await local.git('push', '--quiet', '--set-upstream', 'origin', 'main');
    return { local, remote };
  }

  private async open() {
    this.repo = await Repository.open(this.runner, this.root);
    this.service = new OperationService(this.repo, { maxFileSize: () => MAX_FILE_SIZE });
  }

  async git(...args: string[]): Promise<string> {
    return (await this.runner.run(this.root, args)).stdout.trimEnd();
  }

  async write(path: string, content: string | Buffer): Promise<void> {
    await mkdir(dirname(join(this.root, path)), { recursive: true });
    await writeFile(join(this.root, path), content);
  }

  /** Content of a file, or null when it doesn't exist. */
  read(path: string): Promise<string | null> {
    return readFile(join(this.root, path), 'utf8').catch(() => null);
  }

  remove(path: string): Promise<void> {
    return rm(join(this.root, path), { recursive: true });
  }

  async commitFile(path: string, content: string | Buffer, message = `Change ${path}`): Promise<string> {
    await this.write(path, content);
    await this.git('add', '--all', '--', path);
    await this.git('commit', '--quiet', '-m', message);
    return this.git('rev-parse', 'HEAD');
  }

  /** Creates `other` with a change to the same line as main, so that merging it conflicts. */
  async makeConflict(): Promise<void> {
    await this.commitFile('shared.txt', 'base\n', 'Base');
    await this.git('switch', '--quiet', '-c', 'other');
    await this.commitFile('shared.txt', 'theirs\n', 'Theirs');
    await this.git('switch', '--quiet', 'main');
    await this.commitFile('shared.txt', 'ours\n', 'Ours');
  }

  async plan(request: OperationRequest) {
    return this.service.plan(request, { mode: 'beginner', preview: 'auto' });
  }

  /** Plans and runs an action, as a user who agrees would. */
  async perform(request: OperationRequest): Promise<OperationResult> {
    const planned = await this.plan(request);
    if (!planned.ok) throw new Error(`Refused: ${planned.problem}`);
    return this.service.execute(request, planned.plan.fingerprint);
  }

  async performOk(request: OperationRequest): Promise<Extract<OperationResult, { status: 'done' }>> {
    const result = await this.perform(request);
    if (result.status !== 'done') throw new Error(`Expected success, got ${JSON.stringify(result)}`);
    return result;
  }

  /** Everything a user could notice: branches, HEAD, staged content, status and file contents. */
  async fingerprint(): Promise<string> {
    const parts = await Promise.all([
      this.git('for-each-ref', '--format=%(refname) %(objectname) %(upstream)', 'refs/heads', 'refs/tags'),
      this.git('ls-files', '--stage'),
      this.git('stash', 'list', '--format=%H %gs'),
      this.git('status', '--porcelain=v2', '--branch', '--untracked-files=all'),
      this.fileContents(),
    ]);
    return parts.join('\n---\n');
  }

  private async fileContents(): Promise<string> {
    const entries = await readdir(this.root, { recursive: true, withFileTypes: true });
    const paths = entries
      .filter((entry) => entry.isFile())
      .map((entry) => relative(this.root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .filter((path) => !path.startsWith('.git/'))
      .sort();
    const contents = await Promise.all(paths.map((path) => this.read(path)));
    return paths.map((path, index) => `${path}: ${JSON.stringify(contents[index])}`).join('\n');
  }
}
