import { describe, expect, it } from 'vitest';
import { listBackspace, listEnter, listIndent, listLineBreak, listOutdent, parseListLine, type ListEdit } from './list-lines.js';

/** `|` marks the cursor; two of them mark a selection. */
function at(marked: string): ListEdit {
  const start = marked.indexOf('|');
  const end = marked.indexOf('|', start + 1);
  if (end === -1) return { text: marked.replace('|', ''), start, end: start };
  return { text: marked.replace('|', '').replace('|', ''), start, end: end - 1 };
}

function show(edit: ListEdit | undefined): string | undefined {
  if (!edit) return undefined;
  const text = edit.start === edit.end
    ? edit.text.slice(0, edit.start) + '|' + edit.text.slice(edit.start)
    : edit.text.slice(0, edit.start) + '|' + edit.text.slice(edit.start, edit.end) + '|' + edit.text.slice(edit.end);
  return edit.commit ? `${text} (commit)` : text;
}

describe('list line markers', () => {
  it('reads bullets, numbers and their delimiters', () => {
    expect(parseListLine('- a')).toMatchObject({ indent: 0, bullet: '-', markerEnd: 1, contentStart: 2, contentColumn: 2 });
    expect(parseListLine('  10) a')).toMatchObject({ indent: 2, number: 10, delimiter: ')', contentColumn: 6 });
    expect(parseListLine('*')).toMatchObject({ bullet: '*', contentColumn: 2 });
    expect(parseListLine('* * *')).toBeUndefined();
    expect(parseListLine('-a')).toBeUndefined();
    expect(parseListLine('text')).toBeUndefined();
  });
});

describe('Enter in a list', () => {
  it('adds an item with the same marker and splits the text at the cursor', () => {
    expect(show(listEnter(at('- one|')))).toBe('- one\n- |');
    expect(show(listEnter(at('* on|e')))).toBe('* on\n* |e');
    expect(show(listEnter(at('  + one|\n  + two')))).toBe('  + one\n  + |\n  + two');
  });

  it('numbers the new item and the items after it', () => {
    expect(show(listEnter(at('1. one|\n2. two\n3. three')))).toBe('1. one\n2. |\n3. two\n4. three');
    expect(show(listEnter(at('3) one|')))).toBe('3) one\n4) |');
    expect(show(listEnter(at('1. one|\n1. two')))).toBe('1. one\n1. |\n1. two');
  });

  it('keeps nested lines under an item whose number gains a digit', () => {
    expect(show(listEnter(at('8. a|\n9. b\n   - nested')))).toBe('8. a\n9. |\n10. b\n    - nested');
  });

  it('inserts an item above when the cursor is at the start of the text', () => {
    expect(show(listEnter(at('1. one\n2. |two')))).toBe('1. one\n2. \n3. |two');
  });

  it('outdents an empty nested item and ends the list on an empty top-level item', () => {
    expect(show(listEnter(at('- a\n  - |')))).toBe('- a\n- |');
    expect(show(listEnter(at('- a\n- |')))).toBe('- a| (commit)');
    expect(show(listEnter(at('1. a\n2. |\n3. c')))).toBe('1. a|\n2. c (commit)');
  });

  it('continues an item from a continuation line and breaks lines with Shift+Enter', () => {
    expect(show(listEnter(at('- a\n  more|')))).toBe('- a\n  more\n- |');
    expect(show(listLineBreak(at('1. one| two')))).toBe('1. one\n   |two');
    expect(listEnter(at('plain|'))).toBeUndefined();
  });
});

describe('Tab and Shift+Tab in a list', () => {
  it('nests an item under the previous one and moves its children along', () => {
    expect(show(listIndent(at('- a\n- |b\n  - c')))).toBe('- a\n  - |b\n    - c');
    expect(show(listIndent(at('- |a')))).toBe('- |a');
  });

  it('starts a nested numbered list at 1 and renumbers the level it left', () => {
    expect(show(listIndent(at('1. a\n2. b|\n3. c')))).toBe('1. a\n   1. b|\n2. c');
  });

  it('joins a nested level that is already there and takes its marker', () => {
    expect(show(listIndent(at('1. a\n   - x\n2. b|')))).toBe('1. a\n   - x\n   - b|');
    expect(show(listIndent(at('- a\n  1. x\n- b|')))).toBe('- a\n  1. x\n  2. b|');
  });

  it('indents every selected item', () => {
    expect(show(listIndent(at('- a\n- |b\n- c|')))).toBe('- a\n  - |b\n  - c|');
  });

  it('moves an item out to its parent level with the parent marker', () => {
    expect(show(listOutdent(at('- a\n  - |b')))).toBe('- a\n- |b');
    expect(show(listOutdent(at('1. a\n   - b|\n2. c')))).toBe('1. a\n2. b|\n3. c');
    expect(show(listOutdent(at('- a\n  1. x\n  2. |y\n  3. z')))).toBe('- a\n  1. x\n- |y\n  1. z');
    expect(show(listOutdent(at('- |a')))).toBe('- |a');
  });
});

describe('Backspace in a list', () => {
  it('outdents a nested item and removes an empty one', () => {
    expect(show(listBackspace(at('- a\n  - |b')))).toBe('- a\n- |b');
    expect(show(listBackspace(at('1. a\n2. |\n3. c')))).toBe('1. a|\n2. c');
  });

  it('turns an item into a continuation of the one above', () => {
    expect(show(listBackspace(at('- a\n- |b')))).toBe('- a\n|b');
  });

  it('keeps the first marker and leaves other positions to the browser', () => {
    expect(show(listBackspace(at('- |a')))).toBe('- |a');
    expect(listBackspace(at('- a|b'))).toBeUndefined();
    expect(listBackspace(at('- |a|'))).toBeUndefined();
  });
});
