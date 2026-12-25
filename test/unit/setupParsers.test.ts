import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { folderOf, ignoredInHidden, isShown, unquote, withoutNested } from '../../src/core/git/folders';
import { countLfsFiles, parseLfsPatterns } from '../../src/core/git/largeFiles';
import { parsePublicKey, parseSecretKeys } from '../../src/core/git/signing';
import { parseModules } from '../../src/core/git/submodules';

describe('the list of submodules', () => {
  const file = (path: string, name = 'lib') => `submodule.${name}.path\n${path}\0submodule.${name}.url\nhttps://example.com/a.git\0`;

  it('is read with names that have dots, spaces and line breaks', () => {
    expect(parseModules(file('libs/a b', 'my.lib.path') + file('x\ny', 'other') + 'submodule.other.branch\nmain\0')).toEqual([
      { name: 'my.lib.path', path: 'libs/a b', url: 'https://example.com/a.git' },
      { name: 'other', path: 'x\ny', url: 'https://example.com/a.git' },
    ]);
    expect(parseModules('')).toEqual([]);
  });

  // The file comes with the project, so anyone could have written it.
  it.each(['../outside', 'a/../../b', '/etc', '\\\\server\\share', 'C:/Windows', 'a\\..\\..\\b', ''])('ignores the path %j', (path) => {
    expect(parseModules(file(path))).toEqual([]);
  });

  it('keeps an entry without an address', () => {
    expect(parseModules('submodule.a.path\na\0')).toEqual([{ name: 'a', path: 'a', url: '' }]);
  });
});

const name = fc.constantFrom('a', 'b', 'ab', 'c d');
const folder = fc.array(name, { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/'));

describe('folders', () => {
  it('stay on disk when they’re inside or around a chosen one', () => {
    const chosen = ['app/deep', 'docs'];
    for (const shown of ['', 'app', 'app/deep', 'app/deep/er', 'docs/x']) expect(isShown(shown, chosen)).toBe(true);
    for (const hidden of ['application', 'app/deeper', 'doc', 'other']) expect(isShown(hidden, chosen)).toBe(false);
  });

  it('that are inside another one don’t need to be named', async () => {
    expect(withoutNested(['b', 'a/b', 'a', 'ab', 'a'])).toEqual(['a', 'ab', 'b']);
    await fc.assert(
      fc.property(fc.array(folder), folder, (folders, asked) => {
        expect(isShown(asked, withoutNested(folders))).toBe(isShown(asked, folders));
      }),
    );
  });

  it('take ignored files with them only if Git knows the folder', () => {
    const tracked = new Set(['app', 'docs', 'docs/img']);
    const ignored = ['docs/a.local', 'docs/img/b.local', 'docs/build/', 'app/c.local', 'node_modules/', 'top.local'];
    expect(ignoredInHidden(ignored, ['app'], tracked)).toEqual(['docs/a.local', 'docs/img/b.local', 'docs/build/']);
    expect(ignoredInHidden(ignored, ['docs/img'], tracked)).toEqual(['app/c.local']);
    expect(folderOf('a/b/c.txt')).toBe('a/b');
    expect(folderOf('c.txt')).toBe('');
  });

  it('with special characters are read back from the way Git writes them', async () => {
    expect(unquote('plain name')).toBe('plain name');
    expect(unquote('"a\\tb \\"c\\" \\\\ \\303\\274"')).toBe('a\tb "c" \\ ü');
    const quote = (text: string) =>
      `"${[...Buffer.from(text)].map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join('')}"`;
    await fc.assert(fc.property(fc.string({ unit: 'grapheme' }), (text) => void expect(unquote(quote(text))).toBe(text)));
  });
});

describe('Git LFS', () => {
  it('stores what .gitattributes says, where later lines win', () => {
    const text = [
      '# *.zip filter=lfs',
      '*.psd filter=lfs diff=lfs merge=lfs -text',
      'my[[:space:]]files/** filter=lfs -text\r',
      '"with \\"quotes\\"" filter=lfs',
      '*.txt text',
      '*.mov filter=lfs',
      '*.mov -filter',
      '*.gif filter=other',
      '',
      'alone',
    ].join('\n');
    expect(parseLfsPatterns(text)).toEqual(['*.psd', 'my files/**', 'with "quotes"']);
    expect(parseLfsPatterns('')).toEqual([]);
  });

  it('marks files that are only placeholders', () => {
    const output = '4d7a214614 * a.bin\n4d7a214614 - folder/b - c.bin\nnot a file\n';
    expect(countLfsFiles(output)).toEqual({ files: 2, placeholders: 1 });
    expect(countLfsFiles('')).toEqual({ files: 0, placeholders: 0 });
  });
});

describe('keys', () => {
  it.each([
    ['ssh-ed25519 AAAAC3Nz ada@example.com\n', { comment: 'ada@example.com' }],
    ['ecdsa-sha2-nistp256 AAAA my work key', { comment: 'my work key' }],
    ['sk-ssh-ed25519@openssh.com AAAA', { comment: '' }],
    ['-----BEGIN OPENSSH PRIVATE KEY-----', null],
    ['', null],
  ])('reads the public SSH key %j', (text, expected) => {
    expect(parsePublicKey(text)).toEqual(expected);
  });

  it('lists GPG keys that can sign', () => {
    const key = (validity: string, id: string, user: string, abilities = 'scESC') =>
      [
        `sec:${validity}:255:22:${id.slice(-16)}:1700000000:::u:::${abilities}:::+::ed25519:::0:`,
        `fpr:::::::::${id}:`,
        `uid:${validity}::::1700000000::HASH::${user}::::::::::0:`,
        `uid:${validity}::::1700000000::HASH::Another name::::::::::0:`,
        `ssb:${validity}:255:18:1111:1700000000::::::e:::+::cv25519::`,
        `fpr:::::::::${'F'.repeat(40)}:`,
      ].join('\r\n');
    const [good, expired, encryptOnly] = ['A'.repeat(40), 'B'.repeat(40), 'C'.repeat(40)];
    const output = [
      key('u', good, 'Ada\\x3a Lovelace <ada@example.com>'),
      key('e', expired, 'Old'),
      key('r', expired, 'Revoked'),
      key('u', encryptOnly, 'Only encrypts', 'eE'),
    ].join('\n');
    expect(parseSecretKeys(output)).toEqual([{ format: 'openpgp', key: good, label: 'Ada: Lovelace <ada@example.com>' }]);
    expect(parseSecretKeys('')).toEqual([]);
    expect(parseSecretKeys(`sec:u::::::::::SC::\nfpr:::::::::${good}:`)).toEqual([{ format: 'openpgp', key: good, label: good }]);
  });
});
