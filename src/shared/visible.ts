/**
 * Makes characters visible that can make one name look like another: ones that take no space, turn the
 * direction of the text around, or are controls. Only for what’s shown. What’s sent to Git stays as it is.
 */

// Tabs and line breaks stay, and so does the return of a Windows line ending. The joiners and variation
// selectors belong to emoji and to many scripts, so they only count next to plain Latin letters.
const HIDDEN = new RegExp(
  // The classes list characters that join to others on purpose, to find each on its own.
  // eslint-disable-next-line no-misleading-character-class
  [
    // A flag made of tag characters stays whole.
    '(\\u{1F3F4}[\\u{E0020}-\\u{E007E}]+\\u{E007F})',
    '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180E]',
    '[\\u200B\\u200E\\u200F\\u2028-\\u202E\\u2060-\\u206F\\u3164\\uFEFF\\uFFA0\\uFFF9-\\uFFFB\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E007F}]',
    '\\r(?!\\n|$)',
    // A joiner between two characters that aren’t ASCII is part of a word or an emoji.
    '(?<![^\\u0000-\\u007F\\u200B-\\u200F])[\\u200C\\u200D]',
    '[\\u200C\\u200D](?![^\\u0000-\\u007F\\u200B-\\u200F])',
    '(?<=[A-Za-z])[\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}]',
  ].join('|'),
  'gu',
);

const mark = (character: string) => `‹U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`;

export function visible(text: string): string {
  return text.replace(HIDDEN, (found: string, flag: string | undefined) => flag ?? mark(found));
}

/** For initials and the like, where a mark wouldn’t fit. */
export function withoutHidden(text: string): string {
  return text.replace(HIDDEN, (_, flag: string | undefined) => flag ?? '');
}

/** What somebody copied from a shown text, with the real characters of `original` in place of the marks. */
export function asCopied(selected: string, original: string): string {
  const hidden = [...original.matchAll(HIDDEN)].filter((match) => match[1] === undefined).map(([character]) => character);
  return hidden.reduce((text, character) => text.replaceAll(mark(character), character), selected);
}

// Hebrew, Arabic and the other scripts that are read from right to left.
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/** Quotes, brackets and punctuation around a name belong to the sentence. */
const AROUND = /^([“”‘’"'([{]*)(.*?)([“”‘’"')\]},.:;!?…]*)$/u;
/** Words with such letters, together with the ones that follow on the same line. */
const WORD = `\\S*${RIGHT_TO_LEFT.source}\\S*`;
const RUNS = new RegExp(`${WORD}(?:[ \\t]+${WORD})*`, 'gu');

export function isRightToLeft(text: string): boolean {
  return RIGHT_TO_LEFT.test(text);
}

/** Whether the text as a whole reads from right to left, which its first letter decides. */
export function startsRightToLeft(text: string): boolean {
  return RIGHT_TO_LEFT.test(/\p{L}/u.exec(text)?.[0] ?? '');
}

/**
 * Cuts a sentence so that every right-to-left name in it can be set apart, which keeps it from reordering
 * the words around it. The names are at the odd positions.
 */
export function isolationParts(text: string): string[] {
  const parts: string[] = [];
  let end = 0;
  for (const match of text.matchAll(RUNS)) {
    const [, before, name, after] = AROUND.exec(match[0])!;
    const start = match.index + before!.length;
    parts.push(text.slice(end, start), name!);
    end = match.index + match[0].length - after!.length;
  }
  parts.push(text.slice(end));
  return parts;
}
