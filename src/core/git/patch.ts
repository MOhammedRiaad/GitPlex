import { createHash } from 'node:crypto';
import type { DiffHunk } from '../../shared/types';

/**
 * Reads the diff of one file and builds a patch from some of its lines.
 *
 * Files can have any encoding, so everything here is text with one character per byte (latin1).
 * Only `toHunks` turns it into text for people.
 */

export interface PatchLine {
  mark: ' ' | '+' | '-';
  text: string;
  /** The file ends here without a line break. */
  noNewline: boolean;
}

export interface PatchHunk {
  oldStart: number;
  newStart: number;
  heading: string;
  lines: PatchLine[];
}

export interface FilePatch {
  id: string;
  /** Whether the file exists on only one side. */
  change: 'added' | 'deleted' | 'modified';
  /** File mode, when the file exists on only one side. */
  mode: string | null;
  /** The name as Git writes it after “a/” and “b/”, which can be quoted. */
  oldName: string;
  newName: string;
  hunks: PatchHunk[];
}

export type ParsedPatch = FilePatch | 'none' | 'binary' | 'special' | 'submodule';

/** Arguments for `diff` or a command like it. The output is the same for everyone, whatever their settings are. */
export const patchArgs = (...command: string[]): string[] => [
  '-c',
  'diff.suppressBlankEmpty=false',
  '-c',
  'diff.binary=false',
  ...command,
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--unified=3',
  '--inter-hunk-context=0',
];

const REGULAR_FILE = /^100/;
const SUBMODULE = '160000';

/** Parses the output of `patchArgs` for one file. */
export function parsePatch(output: string): ParsedPatch {
  if (output === '') return 'none';
  const lines = output.split('\n');
  let mode: string | null = null;
  let change: FilePatch['change'] = 'modified';
  let names: [string, string] | null = null;
  let at = 1;
  for (; at < lines.length && !lines[at]!.startsWith('@@ '); at++) {
    const line = lines[at]!;
    const match = /^(new file mode|deleted file mode|old mode|index \S+) (\d{6})$/.exec(line);
    if (match) {
      if (match[2] === SUBMODULE) return 'submodule';
      if (!REGULAR_FILE.test(match[2]!)) return 'special';
      if (match[1] === 'new file mode') [change, mode] = ['added', match[2]!];
      if (match[1] === 'deleted file mode') [change, mode] = ['deleted', match[2]!];
    }
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') return 'binary';
    if (line.startsWith('--- ')) {
      const next = lines[at + 1];
      if (!next || !next.startsWith('+++ ')) return 'special';
      names = [line.slice(4), next.slice(4)];
    }
    // A file that became a link, or the other way around, comes as two diffs.
    if (line.startsWith('diff --git ')) return 'special';
  }
  if (!names) return 'none';

  const hunks: PatchHunk[] = [];
  while (at < lines.length && lines[at] !== '') {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/s.exec(lines[at]!);
    if (!match) return 'special';
    const hunk: PatchHunk = { oldStart: Number(match[1]), newStart: Number(match[3]), heading: match[5]!.trim(), lines: [] };
    let oldLeft = Number(match[2] ?? 1);
    let newLeft = Number(match[4] ?? 1);
    at++;
    while (oldLeft > 0 || newLeft > 0 || lines[at]?.startsWith('\\')) {
      const line = lines[at++];
      if (line === undefined) return 'special';
      if (line.startsWith('\\')) {
        const previous = hunk.lines.at(-1);
        if (!previous) return 'special';
        previous.noNewline = true;
        continue;
      }
      const mark = line[0];
      if (mark !== ' ' && mark !== '+' && mark !== '-') return 'special';
      if (mark !== '+') oldLeft--;
      if (mark !== '-') newLeft--;
      hunk.lines.push({ mark, text: line.slice(1), noNewline: false });
    }
    hunks.push(hunk);
  }
  return {
    id: createHash('sha256').update(output, 'latin1').digest('hex').slice(0, 16),
    change,
    mode,
    oldName: withoutPrefix(names[0]),
    newName: withoutPrefix(names[1]),
    hunks,
  };
}

/** Turns `a/name` into `name`, keeping quotes. Git ends names that have spaces with a tab. */
function withoutPrefix(name: string): string {
  const trimmed = name.replace(/\t$/, '');
  return trimmed.startsWith('"') ? `"${trimmed.slice(3)}` : trimmed.slice(2);
}

function withPrefix(prefix: 'a' | 'b', name: string): string {
  return name.startsWith('"') ? `"${prefix}/${name.slice(1)}` : `${prefix}/${name}`;
}

/** Positions of the lines that can be chosen, counted through all hunks. */
export function changedLines(patch: FilePatch): number[] {
  return patch.hunks
    .flatMap((hunk) => hunk.lines)
    .flatMap((line, index) => (line.mark === ' ' ? [] : [index]));
}

/**
 * Builds a patch with only the chosen lines. A `forward` patch applies to the old version of the
 * file, and a `reverse` one is meant for `git apply --reverse` on the new version.
 */
export function selectLines(patch: FilePatch, chosen: ReadonlySet<number>, direction: 'forward' | 'reverse'): string {
  const everything = changedLines(patch).every((index) => chosen.has(index));
  // With only some lines chosen, a file that was going away stays, and is then only modified.
  const staysWithoutAll = direction === 'forward' ? 'deleted' : 'added';
  const change = patch.change === staysWithoutAll && !everything ? 'modified' : patch.change;
  const name = patch.change === 'deleted' ? patch.oldName : patch.newName;
  const [oldName, newName] = [withPrefix('a', name), withPrefix('b', name)];
  const tab = name.includes(' ') ? '\t' : '';
  const header = [
    `diff --git ${oldName} ${newName}`,
    ...(change === 'added' ? [`new file mode ${patch.mode}`] : []),
    ...(change === 'deleted' ? [`deleted file mode ${patch.mode}`] : []),
    change === 'added' ? '--- /dev/null' : `--- ${oldName}${tab}`,
    change === 'deleted' ? '+++ /dev/null' : `+++ ${newName}${tab}`,
  ];

  const body: string[] = [];
  let first = 0;
  let shift = 0;
  for (const hunk of patch.hunks) {
    const picked = hunk.lines.map((line, index) => ({ ...line, chosen: chosen.has(first + index) }));
    first += hunk.lines.length;
    if (!picked.some((line) => line.chosen && line.mark !== ' ')) continue;

    const lines = endLinesProperly(chooseFrom(picked, direction), direction);
    const oldCount = lines.filter((line) => line.mark !== '+').length;
    const newCount = lines.filter((line) => line.mark !== '-').length;
    // The side the patch applies to keeps its line numbers. The other one moves with what was left out.
    let [oldStart, newStart] = [hunk.oldStart, hunk.newStart];
    if (direction === 'forward') newStart = matchingStart(oldStart, oldCount, newCount, shift);
    else oldStart = matchingStart(newStart, newCount, oldCount, -shift);
    shift += newCount - oldCount;
    body.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const line of lines) {
      body.push(line.mark + line.text);
      if (line.noNewline) body.push('\\ No newline at end of file');
    }
  }
  return [...header, ...body, ''].join('\n');
}

/** Git gives a side without lines the number of the line before it. */
function matchingStart(start: number, count: number, otherCount: number, shift: number): number {
  const firstLine = (count === 0 ? start + 1 : start) + shift;
  return otherCount === 0 ? firstLine - 1 : firstLine;
}

interface Pickable extends PatchLine {
  chosen: boolean;
}

/** Leaves out what wasn’t chosen: lines that aren’t there yet disappear, and the others stay as they are. */
function chooseFrom(lines: readonly Pickable[], direction: 'forward' | 'reverse'): PatchLine[] {
  const result: PatchLine[] = [];
  let block: Pickable[] = [];
  const finishBlock = () => {
    result.push(...chooseFromBlock(block, direction));
    block = [];
  };
  for (const line of lines) {
    if (line.mark !== ' ') {
      block.push(line);
      continue;
    }
    finishBlock();
    result.push(plain(line));
  }
  finishBlock();
  return result;
}

/** `block` is a run of changed lines: some deleted ones, replaced by some added ones. */
function chooseFromBlock(block: readonly Pickable[], direction: 'forward' | 'reverse'): PatchLine[] {
  const forward = direction === 'forward';
  // The lines in the file the patch applies to, and the ones that take their place.
  const present = block.filter((line) => line.mark === (forward ? '-' : '+'));
  const arriving = block.filter((line) => line.mark === (forward ? '+' : '-') && line.chosen).map(plain);
  const kept = present.map((line): PatchLine => ({ ...plain(line), mark: line.chosen ? line.mark : ' ' }));

  // Put new lines where the ones they replace were, and not after others that stay.
  const leaving = present.flatMap((line, index) => (line.chosen ? [index] : []));
  const usual = forward ? kept.length : 0;
  const position = leaving.length === 0 ? usual : forward ? leaving.at(-1)! + 1 : leaving[0]!;
  return [...kept.slice(0, position), ...arriving, ...kept.slice(position)];
}

function plain({ mark, text, noNewline }: PatchLine): PatchLine {
  return { mark, text, noNewline };
}

/** Only the last line of the result can go without a line break, or two lines would run together. */
function endLinesProperly(lines: readonly PatchLine[], direction: 'forward' | 'reverse'): PatchLine[] {
  const [present, arriving] = direction === 'forward' ? (['-', '+'] as const) : (['+', '-'] as const);
  const last = lines.findLastIndex((line) => line.mark !== present);
  return lines.flatMap((line, index) => {
    if (!line.noNewline || index >= last || line.mark === present) return [line];
    const ended: PatchLine = { mark: arriving, text: line.text, noNewline: false };
    return line.mark === ' ' ? [{ ...line, mark: present }, ended] : [ended];
  });
}

/** The hunks as readable text with line numbers. */
export function toHunks(patch: FilePatch): DiffHunk[] {
  return patch.hunks.map((hunk) => {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    return {
      heading: toText(hunk.heading),
      lines: hunk.lines.map(({ mark, text }) => ({
        kind: mark === '+' ? 'added' : mark === '-' ? 'deleted' : 'context',
        text: toText(text),
        oldLine: mark === '+' ? null : oldLine++,
        newLine: mark === '-' ? null : newLine++,
      })),
    };
  });
}

export function toText(bytes: string): string {
  return Buffer.from(bytes, 'latin1').toString('utf8');
}
