import { describe, expect, it } from 'vitest';
import { diagnose, type Facts, readPlace } from '../../src/core/git/connection';

const facts: Facts = { keys: [], remembers: true };
const HTTPS = 'https://github.com/a/b.git';
const SSH = 'git@github.com:a/b.git';

describe('where a remote is', () => {
  it.each([
    [HTTPS, 'https', 'github.com', null],
    ['https://ada:secret@github.com/a/b', 'https', 'github.com', null],
    ['http://localhost:8080/x', 'http', 'localhost', null],
    ['git://host/x', 'git', 'host', null],
    [SSH, 'ssh', 'github.com', 'git'],
    ['work:a/b', 'ssh', 'work', null],
    ['ssh://ada@[::1]:22/x', 'ssh', '[::1]', 'ada'],
    ['git+ssh://git@host/x', 'ssh', 'host', 'git'],
    ['C:/projects/x', 'folder', '', null],
    ['C:\\projects\\x', 'folder', '', null],
    ['../x', 'folder', '', null],
    ['/srv/x:y', 'folder', '', null],
    ['file:///srv/x', 'folder', '', null],
  ])('is read from %s', (address, way, host, user) => {
    expect(readPlace(address)).toEqual({ way, host, user });
  });
});

/** What Git and SSH really say, from several systems. */
describe('what’s wrong with a connection', () => {
  it.each<[string, string, string]>([
    ['isn’t the server your computer remembers', SSH, '@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@\nHost key verification failed.\nfatal: Could not read from remote repository.'],
    ['hasn’t connected to github.com before', SSH, 'Host key verification failed.\nfatal: Could not read from remote repository.'],
    ['doesn’t know your SSH key', SSH, 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.'],
    ['doesn’t know your SSH key', SSH, 'Received disconnect from 1.2.3.4 port 22:2: Too many authentication failures'],
    ['program for SSH', SSH, 'error: cannot run ssh: No such file or directory\nfatal: unable to fork'],
    ['confirm your sign-in', HTTPS, "remote: The 'x' organization has enabled or enforced SAML SSO.\nfatal: unable to access 'https://github.com/x/y/': The requested URL returned error: 403"],
    ['git://', 'git://github.com/a/b', 'fatal: remote error:\n  The unauthenticated git protocol on port 9418 is no longer supported.'],
    ['proxy', HTTPS, "fatal: unable to access 'https://github.com/a/b/': Received HTTP code 407 from proxy after CONNECT"],
    ['proxy', HTTPS, "fatal: unable to access 'https://github.com/a/b/': Could not resolve proxy: proxy.example"],
    ['really github.com', HTTPS, "fatal: unable to access 'https://github.com/a/b/': SSL certificate problem: unable to get local issuer certificate"],
    ['really github.com', HTTPS, "fatal: unable to access 'https://github.com/a/b/': schannel: next InitializeSecurityContext failed: SEC_E_UNTRUSTED_ROOT"],
    ['no server named github.com', HTTPS, "fatal: unable to access 'https://github.com/a/b/': Could not resolve host: github.com"],
    ['no server named github.com', SSH, 'ssh: Could not resolve hostname github.com: No such host is known.\nfatal: Could not read from remote repository.'],
    ['not signed in to github.com', HTTPS, "fatal: could not read Username for 'https://github.com': terminal prompts disabled"],
    ['not signed in to github.com', HTTPS, "remote: Invalid username or token. Password authentication is not supported for Git operations.\nfatal: Authentication failed for 'https://github.com/a/b/'"],
    ['doesn’t allow this', HTTPS, "remote: Permission to a/b.git denied to ada.\nfatal: unable to access 'https://github.com/a/b/': The requested URL returned error: 403"],
    ['doesn’t allow this', SSH, 'ERROR: Permission to a/b.git denied to ada.\nfatal: Could not read from remote repository.'],
    ['no such repository', HTTPS, "remote: Repository not found.\nfatal: repository 'https://github.com/a/b/' not found"],
    ['no such repository', SSH, 'ERROR: Repository not found.\nfatal: Could not read from remote repository.'],
    ['no such repository', 'git@gitlab.com:a/b', 'remote: ERROR: The project you were looking for could not be found or you don\'t have permission to view it.'],
    ['in that folder', 'D:/gone', "fatal: 'D:/gone' does not appear to be a git repository\nfatal: Could not read from remote repository."],
    ['trouble right now', HTTPS, "fatal: unable to access 'https://github.com/a/b/': The requested URL returned error: 503"],
    ['github.com didn’t answer', HTTPS, "fatal: unable to access 'https://github.com/a/b/': Failed to connect to github.com port 443 after 21000 ms: Timed out"],
    ['github.com didn’t answer', SSH, 'ssh: connect to host github.com port 22: Connection refused\nfatal: Could not read from remote repository.'],
    ['didn’t give a reason', SSH, 'fatal: Could not read from remote repository.'],
  ])('is said as “%s”', (expected, address, output) => {
    const { problem, advice } = diagnose(output, readPlace(address), facts);
    expect(problem).toContain(expected);
    expect(advice.length).toBeGreaterThan(0);
  });

  it('comes with steps that fit this computer', () => {
    const denied = 'git@github.com: Permission denied (publickey).';
    const steps = (keys: string[]) => diagnose(denied, readPlace(SSH), { ...facts, keys }).advice.join(' ');
    expect(steps([])).toContain('ssh-keygen -t ed25519');
    expect(steps(['/home/a/.ssh/id.pub'])).toContain('Open /home/a/.ssh/id.pub and copy its one line. Add it');
    expect(steps(['/a.pub', '/b.pub'])).toContain('You have 2 keys');
    const signedOut = (remembers: boolean) => diagnose('Authentication failed', readPlace(HTTPS), { ...facts, remembers }).advice.join(' ');
    expect(signedOut(false)).toContain('Git Credential Manager');
    expect(signedOut(true)).not.toContain('Git Credential Manager');
    // The way out of a blocked port.
    expect(diagnose('Connection timed out', readPlace(SSH), facts).advice.join(' ')).toContain('starts with https://');
    expect(diagnose('Host key verification failed', readPlace('ssh://ada@host:7999/x'), facts).advice[0]).toContain('ssh -T ada@host');
  });

  it('never suggests turning a safety check off', () => {
    for (const output of ['SSL certificate problem', 'REMOTE HOST IDENTIFICATION HAS CHANGED', 'Host key verification failed']) {
      expect(diagnose(output, readPlace(HTTPS), facts).advice.join(' ')).not.toMatch(/sslVerify|StrictHostKeyChecking/i);
    }
  });
});
