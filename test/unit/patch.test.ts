import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { changedLines, type FilePatch, type ParsedPatch, parsePatch, type PatchHunk, selectLines, toHunks } from '../../src/core/git/patch';

const diff = (lines: string[], names = ['--- a/f.txt', '+++ b/f.txt'], header: string[] = ['index 1111111..2222222 100644']) =>
  ['diff --git a/f.txt b/f.txt', ...header, ...names, ...lines, ''].join('\n');

function parsed(output: string): FilePatch {
  const patch: ParsedPatch = parsePatch(output);
  if (typeof patch === 'string') throw new Error(patch);
  return patch;
}
const body = (patch: string) => patch.split('\n').slice(patch.split('\n').findIndex((line) => line.startsWith('@@')));
const select = (output: string, lines: number[], direction: 'forward' | 'reverse' = 'forward') =>
  selectLines(parsed(output), new Set(lines), direction);

describe('reading a diff', () => {
  it('numbers the lines on both sides and keeps the heading', () => {
    const patch = parsed(diff(['@@ -3,3 +3,4 @@ function main() {', ' a', '-b', '+B', '+C', ' d']));
    expect(toHunks(patch)).toEqual([
      {
        heading: 'function main() {',
        lines: [
          { kind: 'context', text: 'a', oldLine: 3, newLine: 3 },
          { kind: 'deleted', text: 'b', oldLine: 4, newLine: null },
          { kind: 'added', text: 'B', oldLine: null, newLine: 4 },
          { kind: 'added', text: 'C', oldLine: null, newLine: 5 },
          { kind: 'context', text: 'd', oldLine: 5, newLine: 6 },
        ],
      },
    ]);
    expect(changedLines(patch)).toEqual([1, 2, 3]);
  });

  it('isn’t confused by content that looks like a diff', () => {
    const patch = parsed(diff(['@@ -1,2 +1,2 @@', '--- a/x', '-@@ -1 +1 @@', '+++ b/x', '+diff --git a/x b/x']));
    expect(patch.hunks).toHaveLength(1);
    expect(patch.hunks[0]!.lines.map((line) => line.text)).toEqual(['-- a/x', '@@ -1 +1 @@', '++ b/x', 'diff --git a/x b/x']);
  });

  it('reads text in any encoding as bytes, and shows UTF-8 properly', () => {
    const bytes = Buffer.from(diff(['@@ -1 +1 @@', '-ü', '+日本']), 'utf8').toString('latin1');
    expect(toHunks(parsed(bytes))[0]!.lines.map((line) => line.text)).toEqual(['ü', '日本']);
    expect(Buffer.from(select(bytes, [0, 1]), 'latin1').toString('utf8')).toContain('+日本');
  });

  it.each([
    ['nothing', '', 'none'],
    ['a changed permission', 'diff --git a/f b/f\nold mode 100644\nnew mode 100755\n', 'none'],
    ['a new empty file', 'diff --git a/f b/f\nnew file mode 100644\nindex 0000000..e69de29\n', 'none'],
    ['a binary file', 'diff --git a/f b/f\nindex 1..2 100644\nBinary files a/f and b/f differ\n', 'binary'],
    ['a link', diff(['@@ -1 +1 @@', '-a', '+b'], undefined, ['index 1..2 120000']), 'special'],
    ['a submodule', diff(['@@ -1 +1 @@', '-a', '+b'], undefined, ['index 1..2 160000']), 'submodule'],
    ['a file that became a link', `${diff(['@@ -1 +0,0 @@', '-a'], ['--- a/f', '+++ /dev/null'], ['deleted file mode 100644'])}diff --git a/f b/f\nnew file mode 120000\n`, 'special'],
    ['a diff that was cut off', diff(['@@ -1,5 +1,5 @@', ' a']).trimEnd(), 'special'],
  ])('recognizes %s', (_, output, expected) => {
    expect(parsePatch(output)).toBe(expected);
  });

  it('has an ID that changes with the content', () => {
    const one = parsed(diff(['@@ -1 +1 @@', '-a', '+b']));
    expect(one.id).toMatch(/^[0-9a-f]{16}$/);
    expect(parsed(diff(['@@ -1 +1 @@', '-a', '+b'])).id).toBe(one.id);
    expect(parsed(diff(['@@ -1 +1 @@', '-a', '+c'])).id).not.toBe(one.id);
  });
});

describe('building a patch from some lines', () => {
  const change = diff(['@@ -1,4 +1,4 @@', ' top', '-a', '-b', '+A', '+B', ' end']);

  it('keeps everything when everything is chosen', () => {
    expect(select(change, [1, 2, 3, 4])).toBe(
      'diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1,4 +1,4 @@\n top\n-a\n-b\n+A\n+B\n end\n',
    );
  });

  it('puts a new line where the one it replaces was', () => {
    expect(body(select(change, [1, 3]))).toEqual(['@@ -1,4 +1,4 @@', ' top', '-a', '+A', ' b', ' end', '']);
    expect(body(select(change, [2, 4]))).toEqual(['@@ -1,4 +1,4 @@', ' top', ' a', '-b', '+B', ' end', '']);
    // Taking the first pair back leaves B, and the second one leaves A.
    expect(body(select(change, [1, 3], 'reverse'))).toEqual(['@@ -1,4 +1,4 @@', ' top', '-a', '+A', ' B', ' end', '']);
    expect(body(select(change, [2, 4], 'reverse'))).toEqual(['@@ -1,4 +1,4 @@', ' top', ' A', '-b', '+B', ' end', '']);
  });

  it('adds without removing, and removes without adding', () => {
    expect(body(select(change, [3]))).toEqual(['@@ -1,4 +1,5 @@', ' top', ' a', ' b', '+A', ' end', '']);
    expect(body(select(change, [2]))).toEqual(['@@ -1,4 +1,3 @@', ' top', ' a', '-b', ' end', '']);
  });

  it('leaves out parts without a chosen line, and moves the line numbers after them', () => {
    const two = diff(['@@ -1,1 +1,3 @@', ' a', '+1', '+2', '@@ -10,2 +12,3 @@', ' j', '+3', ' k']);
    expect(body(select(two, [4]))).toEqual(['@@ -10,2 +10,3 @@', ' j', '+3', ' k', '']);
    expect(body(select(two, [1, 4]))).toEqual(['@@ -1,1 +1,2 @@', ' a', '+1', '@@ -10,2 +11,3 @@', ' j', '+3', ' k', '']);
    expect(body(select(two, [4], 'reverse'))).toEqual(['@@ -12,2 +12,3 @@', ' j', '+3', ' k', '']);
  });

  it('creates only part of a new file, and keeps the rest of a file that’s being deleted', () => {
    const created = diff(['@@ -0,0 +1,2 @@', '+a', '+b'], ['--- /dev/null', '+++ b/f.txt'], ['new file mode 100755']);
    expect(select(created, [1])).toBe(
      'diff --git a/f.txt b/f.txt\nnew file mode 100755\n--- /dev/null\n+++ b/f.txt\n@@ -0,0 +1,1 @@\n+b\n',
    );
    // Taking back one line leaves the file there, so this isn't a new file anymore.
    expect(select(created, [1], 'reverse')).toBe('diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1,1 +1,2 @@\n a\n+b\n');
    expect(select(created, [0, 1], 'reverse')).toContain('new file mode 100755\n--- /dev/null');

    const deleted = diff(['@@ -1,2 +0,0 @@', '-a', '-b'], ['--- a/f.txt', '+++ /dev/null'], ['deleted file mode 100644']);
    expect(select(deleted, [0])).toBe('diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1,2 +1,1 @@\n-a\n b\n');
    expect(select(deleted, [0, 1])).toContain('deleted file mode 100644\n--- a/f.txt\n+++ /dev/null');
    expect(select(deleted, [1], 'reverse')).toContain('deleted file mode 100644');
  });

  it('keeps names with spaces and quotes the way Git writes them', () => {
    const spaced = select(diff(['@@ -1 +1 @@', '-a', '+b'], ['--- a/my file\t', '+++ b/my file\t']), [0]);
    expect(spaced).toContain('diff --git a/my file b/my file\n--- a/my file\t\n+++ b/my file\t\n');
    const quoted = select(diff(['@@ -1 +1 @@', '-a', '+b'], ['--- "a/\\303\\274"', '+++ "b/\\303\\274"']), [0]);
    expect(quoted).toContain('diff --git "a/\\303\\274" "b/\\303\\274"\n--- "a/\\303\\274"\n+++ "b/\\303\\274"\n');
  });

  it('adds the missing line break when another line follows', () => {
    const last = diff(['@@ -1 +1,2 @@', '-a', '\\ No newline at end of file', '+a', '+b']);
    expect(body(select(last, [2]))).toEqual(['@@ -1,1 +1,2 @@', '-a', '\\ No newline at end of file', '+a', '+b', '']);
    const removed = diff(['@@ -1,2 +1 @@', '-a', '-b', '+a', '\\ No newline at end of file']);
    expect(body(select(removed, [1], 'reverse'))).toEqual(['@@ -1,2 +1,1 @@', '-b', ' a', '\\ No newline at end of file', '']);
  });
});

/** A file as lines, where the last one may lack its line break. */
interface Content {
  lines: string[];
  noNewline: boolean;
}

/** Applies a patch strictly: every line it expects has to be there, and lines can’t run together. */
function apply(content: Content, patch: string, reverse: boolean): Content {
  const [leave, arrive] = reverse ? ['+', '-'] : ['-', '+'];
  const input = patch.split('\n').slice(0, -1);
  const source = content.lines.map((line, index) => ({
    line,
    open: content.noNewline && index === content.lines.length - 1,
  }));
  const result: typeof source = [];
  let used = 0;
  let at = input.findIndex((line) => line.startsWith('@@'));
  while (at < input.length) {
    const numbers = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(input[at++]!)!.slice(1).map(Number);
    const [start, count, otherStart, otherCount] = (reverse ? [2, 3, 0, 1] : [0, 1, 2, 3]).map((index) => numbers[index]!) as [
      number,
      number,
      number,
      number,
    ];
    const first = count === 0 ? start : start - 1;
    while (used < first) result.push(source[used++]!);
    const [usedBefore, resultBefore] = [used, result.length];
    expect(otherStart).toBe(otherCount === 0 ? resultBefore : resultBefore + 1);
    for (; at < input.length && !/^@@ -/.test(input[at]!); at++) {
      const [mark, line] = [input[at]![0]!, input[at]!.slice(1)];
      const open = input[at + 1]?.startsWith('\\') ?? false;
      if (mark !== arrive) expect(source[used++]).toEqual({ line, open });
      if (mark !== leave) result.push({ line, open });
      if (open) at++;
    }
    expect([used - usedBefore, result.length - resultBefore]).toEqual([count, otherCount]);
  }
  result.push(...source.slice(used));
  expect(result.slice(0, -1).filter((line) => line.open)).toEqual([]);
  return { lines: result.map(({ line }) => line), noNewline: result.at(-1)?.open ?? false };
}

const text = fc.constantFrom('a', 'b', '', '-', '+x', ' y', '@@', '\\ z');
/** Changes in order. Within a run of changes, Git lists deleted lines before added ones. */
type Part = { keep: string[] } | { del: string[]; add: string[] };
const script: fc.Arbitrary<Part[]> = fc.array(
  fc.oneof(
    { weight: 2, arbitrary: fc.record({ keep: fc.array(text, { minLength: 1, maxLength: 9 }) }) },
    { weight: 3, arbitrary: fc.record({ del: fc.array(text, { maxLength: 4 }), add: fc.array(text, { maxLength: 4 }) }) },
  ),
  { maxLength: 7 },
);

/** Builds both versions, and their diff with up to three lines of context like Git’s. */
function build(parts: Part[], oldEnds: boolean, newEnds: boolean) {
  type Line = PatchHunk['lines'][number];
  const all: Line[] = parts.flatMap((part) =>
    'keep' in part
      ? part.keep.map((t): Line => ({ mark: ' ', text: t, noNewline: false }))
      : [
          ...part.del.map((t): Line => ({ mark: '-', text: t, noNewline: false })),
          ...part.add.map((t): Line => ({ mark: '+', text: t, noNewline: false })),
        ],
  );
  const lastOld = all.findLastIndex((line) => line.mark !== '+');
  const lastNew = all.findLastIndex((line) => line.mark !== '-');
  // One line that both sides end with can't have a line break on only one of them.
  const shared = lastOld === lastNew;
  if (oldEnds && lastOld !== -1 && all[lastOld]!.mark === '-') all[lastOld]!.noNewline = true;
  if (newEnds && lastNew !== -1 && all[lastNew]!.mark === '+') all[lastNew]!.noNewline = true;
  if (shared && oldEnds && lastOld !== -1) all[lastOld]!.noNewline = true;

  const near = all.map((_, index) => all.slice(Math.max(0, index - 3), index + 4).some((line) => line.mark !== ' '));
  const hunks: PatchHunk[] = [];
  let [oldLine, newLine] = [1, 1];
  all.forEach((line, index) => {
    if (near[index]) {
      if (!near[index - 1]) hunks.push({ oldStart: oldLine, newStart: newLine, heading: '', lines: [] });
      hunks.at(-1)!.lines.push(line);
    }
    if (line.mark !== '+') oldLine++;
    if (line.mark !== '-') newLine++;
  });
  for (const hunk of hunks) {
    if (hunk.lines.every((line) => line.mark === '+')) hunk.oldStart--;
    if (hunk.lines.every((line) => line.mark === '-')) hunk.newStart--;
  }
  const side = (mark: '+' | '-'): Content => {
    const lines = all.filter((line) => line.mark !== mark);
    return { lines: lines.map((line) => line.text), noNewline: lines.at(-1)?.noNewline ?? false };
  };
  const patch: FilePatch = { id: '', change: 'modified', mode: null, oldName: 'f', newName: 'f', hunks };
  return { patch, before: side('+'), after: side('-') };
}

const sorted = (lines: string[]) => [...lines].sort();

describe('any choice of lines from any change', () => {
  const cases = fc.tuple(script, fc.boolean(), fc.boolean(), fc.array(fc.boolean(), { minLength: 1, maxLength: 13 }));

  it.each(['forward', 'reverse'] as const)('changes exactly those lines, %s', async (direction) => {
    await fc.assert(
      fc.property(cases, ([parts, oldEnds, newEnds, coin]) => {
        const { patch, before, after } = build(parts, oldEnds, newEnds);
        const chosen = new Set(changedLines(patch).filter((_, index) => coin[index % coin.length]));
        fc.pre(chosen.size > 0);
        const reverse = direction === 'reverse';
        const [from, leaves] = reverse ? [after, '+'] : [before, '-'];
        const result = apply(from, selectLines(patch, chosen, direction), reverse);

        const lines = patch.hunks.flatMap((hunk) => hunk.lines);
        const picked = (mark: string) => lines.filter((line, index) => line.mark === mark && chosen.has(index)).map((line) => line.text);
        // What's left, plus what was taken away, is what was there, plus what was added.
        expect(sorted([...result.lines, ...picked(leaves)])).toEqual(
          sorted([...from.lines, ...picked(reverse ? '-' : '+')]),
        );
        if (chosen.size === changedLines(patch).length) expect(result).toEqual(reverse ? before : after);
      }),
      { numRuns: 3000 },
    );
  }, 60_000);
});
