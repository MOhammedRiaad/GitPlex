import { describe, expect, it } from 'vitest';
import { pageUrl, readWebsite, serverOf, splitAddress, type Website } from '../../src/shared/website';

const site = (address: string, known = {}): Website => {
  const result = readWebsite(address, known);
  if ('reason' in result) throw new Error(JSON.stringify(result));
  return result;
};
const home = (address: string, known = {}) => site(address, known).home;

describe('the website of a remote', () => {
  it.each([
    ['https://github.com/Team/App.git', 'https://github.com/Team/App'],
    ['https://ada:secret@github.com/Team/App/', 'https://github.com/Team/App'],
    ['http://github.com/Team/App', 'https://github.com/Team/App'],
    ['http://ada:secret@gitea.example.com:3000/team/app.git', 'http://gitea.example.com:3000/team/app'],
    ['https://gitea.example.com:8443/team/app.git', 'https://gitea.example.com:8443/team/app'],
    ['git@github.com:Team/App.git', 'https://github.com/Team/App'],
    ['github.com:Team/App', 'https://github.com/Team/App'],
    ['ssh://git@github.com:22/Team/App.git', 'https://github.com/Team/App'],
    ['ssh://git@ssh.github.com:443/Team/App.git', 'https://github.com/Team/App'],
    ['git://github.com/Team/App.git', 'https://github.com/Team/App'],
    ['git+ssh://git@github.com/Team/App.git', 'https://github.com/Team/App'],
    ['https://GitHub.com/a/b', 'https://github.com/a/b'],
    ['https://gitlab.com/group/sub/app.git', 'https://gitlab.com/group/sub/app'],
    ['ssh://git@gitlab.example.com:2222/group/app.git', 'https://gitlab.example.com/group/app'],
    ['https://gitlab.example.com:8443/group/app', 'https://gitlab.example.com:8443/group/app'],
    ['git@bitbucket.org:team/app.git', 'https://bitbucket.org/team/app'],
    ['ssh://git@altssh.bitbucket.org:443/team/app.git', 'https://bitbucket.org/team/app'],
    ['https://codeberg.org/ada/app.git', 'https://codeberg.org/ada/app'],
    ['git@forgejo.example.org:ada/app', 'https://forgejo.example.org/ada/app'],
    ['https://org@dev.azure.com/org/project/_git/repo', 'https://dev.azure.com/org/project/_git/repo'],
    ['git@ssh.dev.azure.com:v3/org/My%20Project/repo', 'https://dev.azure.com/org/My%2520Project/_git/repo'],
    ['git@ssh.dev.azure.com:v3/org/project/repo', 'https://dev.azure.com/org/project/_git/repo'],
    ['https://org.visualstudio.com/project/_git/repo', 'https://org.visualstudio.com/project/_git/repo'],
    ['https://org.visualstudio.com/DefaultCollection/project/_git/repo', 'https://org.visualstudio.com/DefaultCollection/project/_git/repo'],
    ['org@vs-ssh.visualstudio.com:v3/org/project/repo', 'https://org.visualstudio.com/project/_git/repo'],
    ['https://dev.azure.com/org/project/_git/a%20b', 'https://dev.azure.com/org/project/_git/a%20b'],
  ])('is found for %s', (address, expected) => {
    expect(home(address)).toBe(expected);
  });

  it('keeps the case of the project, and encodes every part', () => {
    expect(site('https://github.com/Té%20am/A%23p.git').project).toEqual(['Té am', 'A#p']);
    expect(home('https://github.com/Té%20am/A%23p.git')).toBe('https://github.com/T%C3%A9%20am/A%23p');
    expect(home('git@github.com:team/a?b&c')).toBe('https://github.com/team/a%3Fb%26c');
  });

  it('never has a user name, password or port of SSH in it', () => {
    for (const address of ['https://ada:secret@github.com/a/b', 'ssh://ada:secret@github.com:2222/a/b']) {
      expect(home(address)).toBe('https://github.com/a/b');
    }
  });

  it.each(['C:/projects/app', 'C:\\projects\\app', '../app', '/srv/app.git', 'file:///srv/app.git', '\\\\server\\share\\app', ''])('is none for the folder “%s”', (address) => {
    expect(readWebsite(address)).toEqual({ reason: 'local' });
  });

  it.each(['codecommit::eu-west-1://repo', 'https://', 'ftp://github.com/a/b', 'https://github.com/onlyowner', 'git@github.com:a/..', 'https://dev.azure.com/org'])(
    'can’t be told for “%s”',
    (address) => {
      expect(readWebsite(address)).toMatchObject({ reason: 'unreadable' });
    },
  );

  it('names a host it doesn’t know, and short names from SSH settings', () => {
    expect(readWebsite('git@git.example.com:a/b')).toEqual({ reason: 'unknown', host: 'git.example.com', short: false });
    expect(readWebsite('work:a/b')).toEqual({ reason: 'unknown', host: 'work', short: true });
    expect(readWebsite('https://gitlab/a/b')).toMatchObject({ reason: 'unknown', short: true });
  });

  it('takes the setting for unknown hosts, in any case, and ignores wrong values', () => {
    expect(site('git@Git.Example.com:a/b', { 'git.example.com': 'gitlab' })).toMatchObject({ server: 'gitlab', name: 'GitLab' });
    expect(readWebsite('git@git.example.com:a/b', { 'git.example.com': 'svn' })).toMatchObject({ reason: 'unknown' });
    expect(site('git@git.example.com:a/b', { 'git.example.com': 'gitea' }).name).toBe('Gitea');
  });

  it('only supports Bitbucket Cloud', () => {
    expect(readWebsite('https://bitbucket.example.com/scm/key/app')).toEqual({ reason: 'unsupported', host: 'bitbucket.example.com' });
    expect(readWebsite('git@git.example.com:a/b', { 'git.example.com': 'bitbucket' })).toMatchObject({ reason: 'unsupported' });
  });

  it('names each server as people do', () => {
    expect(site('https://codeberg.org/a/b').name).toBe('Codeberg');
    expect(site('https://forgejo.example.org/a/b').name).toBe('Forgejo');
    expect(site('https://dev.azure.com/o/p/_git/r').name).toBe('Azure DevOps');
    expect(serverOf(undefined)).toBeNull();
    expect(splitAddress('C:/a')).toBeNull();
  });
});

const oid = 'a'.repeat(40);
const branch = 'feature/a #1';
const servers = {
  github: 'https://github.com/a/b',
  gitlab: 'https://gitlab.com/a/b',
  bitbucket: 'https://bitbucket.org/a/b',
  azure: 'https://dev.azure.com/o/p/_git/r',
  gitea: 'https://codeberg.org/a/b',
};

describe('the pages of a project', () => {
  const url = (server: keyof typeof servers, page: Parameters<typeof pageUrl>[1]) => pageUrl(site(servers[server]), page);

  it.each([
    ['github', 'https://github.com/a/b/tree/feature/a%20%231'],
    ['gitlab', 'https://gitlab.com/a/b/-/tree/feature/a%20%231'],
    ['bitbucket', 'https://bitbucket.org/a/b/branch/feature/a%20%231'],
    ['azure', 'https://dev.azure.com/o/p/_git/r?version=GBfeature%2Fa%20%231'],
    ['gitea', 'https://codeberg.org/a/b/src/branch/feature/a%20%231'],
  ] as const)('show a branch on %s', (server, expected) => {
    expect(url(server, { kind: 'branch', branch })).toBe(expected);
  });

  it.each([
    ['github', `https://github.com/a/b/commit/${oid}`],
    ['gitlab', `https://gitlab.com/a/b/-/commit/${oid}`],
    ['bitbucket', `https://bitbucket.org/a/b/commits/${oid}`],
    ['azure', `https://dev.azure.com/o/p/_git/r/commit/${oid}`],
    ['gitea', `https://codeberg.org/a/b/commit/${oid}`],
  ] as const)('show a commit on %s', (server, expected) => {
    expect(url(server, { kind: 'commit', commit: oid })).toBe(expected);
  });

  const file = 'src/a b/ü?#.ts';
  const encoded = 'src/a%20b/%C3%BC%3F%23.ts';

  it.each([
    ['github', `blob/${oid}/${encoded}`, '#L3', '#L3-L7'],
    ['gitlab', `-/blob/${oid}/${encoded}`, '#L3', '#L3-7'],
    ['bitbucket', `src/${oid}/${encoded}`, '#lines-3', '#lines-3:7'],
    ['gitea', `src/commit/${oid}/${encoded}`, '#L3', '#L3-L7'],
  ] as const)('show a file, a line and lines on %s', (server, path, one, range) => {
    const base = `${servers[server]}/${path}`;
    expect(url(server, { kind: 'file', commit: oid, path: file })).toBe(base);
    expect(url(server, { kind: 'file', commit: oid, path: file, lines: { from: 3, to: 3 } })).toBe(`${base}${one}`);
    expect(url(server, { kind: 'file', commit: oid, path: file, lines: { from: 3, to: 7 } })).toBe(`${base}${range}`);
  });

  it('show a file and lines on Azure, which ends a range at the next line', () => {
    expect(url('azure', { kind: 'file', commit: oid, path: 'a b.ts' })).toBe(`${servers.azure}?path=%2Fa%20b.ts&version=GC${oid}&_a=contents`);
    expect(url('azure', { kind: 'file', commit: oid, path: 'a.ts', lines: { from: 3, to: 7 } })).toBe(
      `${servers.azure}?path=%2Fa.ts&version=GC${oid}&line=3&lineEnd=8&lineStartColumn=1&lineEndColumn=1&_a=contents`,
    );
  });

  it('asks GitHub for the text of Markdown, so that lines can be marked', () => {
    expect(url('github', { kind: 'file', commit: oid, path: 'a.md', lines: { from: 1, to: 2 } })).toBe(`${servers.github}/blob/${oid}/a.md?plain=1#L1-L2`);
    expect(url('github', { kind: 'file', commit: oid, path: 'a.md' })).toBe(`${servers.github}/blob/${oid}/a.md`);
  });

  it.each([
    ['github', 'https://github.com/a/b/compare/v1...main'],
    ['gitlab', 'https://gitlab.com/a/b/-/compare/v1...main'],
    ['bitbucket', 'https://bitbucket.org/a/b/branches/compare/main%0Dv1'],
    ['azure', 'https://dev.azure.com/o/p/_git/r/branchCompare?baseVersion=GTv1&targetVersion=GBmain'],
    ['gitea', 'https://codeberg.org/a/b/compare/v1...main'],
  ] as const)('compare two versions on %s', (server, expected) => {
    expect(url(server, { kind: 'compare', from: { kind: 'tag', name: 'v1' }, to: { kind: 'branch', name: 'main' } })).toBe(expected);
  });

  it.each([
    ['github', 'https://github.com/a/b/compare/main...topic?expand=1'],
    ['gitlab', 'https://gitlab.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=topic&merge_request%5Btarget_branch%5D=main'],
    ['bitbucket', 'https://bitbucket.org/a/b/pull-requests/new?source=topic&dest=main'],
    ['azure', 'https://dev.azure.com/o/p/_git/r/pullrequestcreate?sourceRef=topic&targetRef=main'],
    ['gitea', 'https://codeberg.org/a/b/compare/main...topic'],
  ] as const)('start a pull request on %s', (server, expected) => {
    expect(url(server, { kind: 'pullRequest', branch: 'topic', into: 'main' })).toBe(expected);
  });

  it('leave the target out when it isn’t known', () => {
    expect(url('github', { kind: 'pullRequest', branch: 'topic', into: null })).toBe('https://github.com/a/b/compare/topic?expand=1');
    expect(url('gitlab', { kind: 'pullRequest', branch: 'a&b=c', into: null })).toBe('https://gitlab.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=a%26b%3Dc');
  });

  it('name the owner of a fork on GitHub', () => {
    expect(url('github', { kind: 'pullRequest', branch: 'a/b', into: 'main', owner: 'Ada' })).toBe('https://github.com/a/b/compare/main...Ada:a/b?expand=1');
  });
});
