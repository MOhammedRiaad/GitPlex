import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { asCopied, isolationParts, startsRightToLeft, visible, withoutHidden } from '../../src/shared/visible';

/** Never left as they are, wherever they stand. */
const ALWAYS = [
  0x00, 0x07, 0x1b, 0x7f, 0x85, 0x9f, 0xad, 0x61c, 0x180e, 0x200b, 0x200e, 0x200f, 0x2028, 0x202a, 0x202b,
  0x202c, 0x202d, 0x202e, 0x2060, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0x3164, 0xfeff, 0xfff9, 0xe0041,
].map((code) => String.fromCodePoint(code));
const PIECES = ['a', 'b', ' ', '-', '"', 'é', 'ש', 'ل', '👩', '\n', '\t', '\r', '\u200c', '\u200d', '\ufe0f', '‹', '›', 'U+202E', ...ALWAYS];
const texts = fc.array(fc.constantFrom(...PIECES), { maxLength: 30 }).map((pieces) => pieces.join(''));

describe('visible', () => {
  it('writes out what turns the text around or takes no space', () => {
    expect(visible('main\u202Egnp.exe')).toBe('main‹U+202E›gnp.exe');
    expect(visible('ma\u200Bin')).toBe('ma‹U+200B›in');
    expect(visible('\uFEFFa\u0000\u009F')).toBe('‹U+FEFF›a‹U+0000›‹U+009F›');
  });

  it.each(ALWAYS)('never leaves %j', (character) => {
    expect(visible(`a${character}b`)).toBe(`a‹U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›b`);
  });

  it('keeps tabs, line breaks and Windows line endings', () => {
    expect(visible('one\n\ttwo\r\nthree\r')).toBe('one\n\ttwo\r\nthree\r');
    expect(visible('one\rtwo')).toBe('one‹U+000D›two');
  });

  it.each(['ענף-ראשי', 'فرع جديد', 'می‌خواهم', 'क्‍ष', '👩‍👩‍👧', '❤️‍🔥', '1️⃣', '#️⃣', '🏴\u{E0067}\u{E0062}\u{E007F}', 'café 中文'])('leaves %s as it is', (text) => {
    expect(visible(text)).toBe(text);
  });

  it('writes out joiners and selectors that hide among plain letters', () => {
    expect(visible('ma\u200Din')).toBe('ma‹U+200D›in');
    expect(visible('main\u200C')).toBe('main‹U+200C›');
    expect(visible('ש\u200Dx')).toBe('ש‹U+200D›x');
    expect(visible('ma\uFE0Fin')).toBe('ma‹U+FE0F›in');
  });

  it('leaves nothing hidden, whatever it gets', () => {
    fc.assert(
      fc.property(texts, (text) => {
        const shown = visible(text);
        for (const character of ALWAYS) expect(shown).not.toContain(character);
        expect(visible(shown)).toBe(shown);
      }),
    );
  });

  it('changes nothing in text without controls, joiners and selectors', () => {
    const plain = fc.string({ unit: 'grapheme-ascii' });
    fc.assert(
      fc.property(plain, (text) => {
        const printable = text.replace(/[^ -~\t\n]/g, '');
        expect(visible(printable)).toBe(printable);
      }),
    );
  });

  it('can be taken back when somebody copies the text', () => {
    const marked = fc.array(fc.constantFrom('a', ' ', 'ש', ...ALWAYS), { maxLength: 20 }).map((pieces) => pieces.join(''));
    fc.assert(
      fc.property(marked, (text) => {
        expect(asCopied(visible(text), text)).toBe(text);
      }),
    );
  });
});

describe('asCopied', () => {
  it('puts the real characters back into a part of a command', () => {
    expect(asCopied('a‹U+202E›b', 'git switch a\u202Eb')).toBe('a\u202Eb');
  });

  it('leaves marks that somebody wrote out themselves', () => {
    expect(asCopied('echo ‹U+202E›', 'echo ‹U+202E›')).toBe('echo ‹U+202E›');
  });
});

describe('withoutHidden', () => {
  it('drops them', () => {
    expect(withoutHidden('\u202EAda\u200B Lovelace')).toBe('Ada Lovelace');
  });
});

describe('startsRightToLeft', () => {
  it.each([['עברית', true], ['العربية: خصم', true], ['12 “עברית” x', true], ['fix עברית', false], ['main', false], ['123', false], ['', false]])('knows what %j is', (text, expected) => {
    expect(startsRightToLeft(text)).toBe(expected);
  });
});

describe('isolationParts', () => {
  const names = (text: string) => isolationParts(text).filter((_, index) => index % 2);

  it('takes out right-to-left names, without the quotes around them', () => {
    expect(names('Merge “ענף” into main.')).toEqual(['ענף']);
    expect(names('Switch to feature/فرع-2, then push to origin/עוד.')).toEqual(['feature/فرع-2', 'origin/עוד']);
    expect(names('שלום עולם\nnext')).toEqual(['שלום עולם']);
    expect(names('Switch to main')).toEqual([]);
  });

  it('loses nothing', () => {
    fc.assert(
      fc.property(texts, (text) => {
        expect(isolationParts(text).join('')).toBe(text);
      }),
    );
  });
});
