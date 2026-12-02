/**
 * Keyboard commands for editing one Markdown list as its source lines.
 *
 * The editor shows a top-level list as plain Markdown in a text field. These
 * functions take the field's text and selection and return the new text and
 * selection, so Enter, Tab, Shift+Tab and Backspace behave like a bulleted
 * text box while the result stays ordinary Markdown. They only change the
 * lines they act on, keep each item's marker style (`-`, `*`, `+`, `1.`,
 * `1)`), and keep nested lines aligned under their item when a marker changes
 * width. The module has no dependencies, so the browser editor can import it.
 */

export interface ListMarker {
  /** Spaces before the marker. */
  indent: number;
  bullet?: '-' | '*' | '+';
  number?: number;
  delimiter?: '.' | ')';
  /** Offset in the line just after the marker. */
  markerEnd: number;
  /** Offset in the line where the item's text starts. */
  contentStart: number;
  /** Column where the lines of a nested block must start to belong to this item. */
  contentColumn: number;
}

/** The text of a list field and its selection. `commit` asks the editor to save. */
export interface ListEdit {
  text: string;
  start: number;
  end: number;
  commit?: boolean;
}

const ITEM_LINE = /^( *)(?:([-*+])|(\d{1,9})([.)]))(?=[\t ]|$)([\t ]*)/u;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[\t ]*\1){2,}[\t ]*$/u;

/** Read the list marker at the start of a line, if the line starts a list item. */
export function parseListLine(line: string): ListMarker | undefined {
  const match = ITEM_LINE.exec(line);
  if (!match || THEMATIC_BREAK.test(line)) return undefined;
  const indent = match[1].length;
  const markerEnd = indent + (match[2] ?? `${match[3]}${match[4]}`).length;
  const gap = match[5];
  // One to four spaces separate the marker from the text; more start indented code.
  const width = gap.length >= 1 && gap.length <= 4 && !gap.includes('\t') ? gap.length : 1;
  return {
    indent,
    ...(match[2] ? { bullet: match[2] as ListMarker['bullet'] } : { number: Number(match[3]), delimiter: match[4] as ListMarker['delimiter'] }),
    markerEnd,
    contentStart: markerEnd + gap.length,
    contentColumn: markerEnd + width,
  };
}

const markerText = (marker: Pick<ListMarker, 'bullet' | 'number' | 'delimiter'>) =>
  marker.bullet ?? `${marker.number}${marker.delimiter}`;
const leading = (line: string) => /^ */u.exec(line)![0].length;
const blank = (line: string) => !line.trim();
const sameList = (left: ListMarker, right: ListMarker) =>
  left.bullet ? left.bullet === right.bullet : Boolean(right.delimiter) && left.delimiter === right.delimiter;

function lineIndexAt(lines: string[], offset: number): number {
  let position = 0;
  for (let index = 0; index < lines.length; index++) {
    if (offset <= position + lines[index].length) return index;
    position += lines[index].length + 1;
  }
  return lines.length - 1;
}

function lineOffset(lines: string[], index: number): number {
  let position = 0;
  for (let line = 0; line < index; line++) position += lines[line].length + 1;
  return position;
}

/** The index after the last line that belongs to the item on line `index`. */
function subtreeEnd(lines: string[], index: number): number {
  const item = parseListLine(lines[index])!;
  let end = index + 1;
  for (let line = index + 1; line < lines.length; line++) {
    const text = lines[line];
    if (blank(text)) continue;
    const lazy = !parseListLine(text) && !blank(lines[line - 1]);
    if (leading(text) > item.indent || lazy) end = line + 1;
    else break;
  }
  return end;
}

/** Whether the line at `index` belongs to the list level at `indent` when scanning past it. */
function scanStep(lines: string[], index: number, indent: number, marker: ListMarker): 'sibling' | 'skip' | 'stop' {
  const text = lines[index];
  if (blank(text)) return 'skip';
  const item = parseListLine(text);
  if (item) {
    if (item.indent === indent) return sameList(item, marker) ? 'sibling' : 'stop';
    return item.indent > indent ? 'skip' : 'stop';
  }
  if (leading(text) > indent) return 'skip';
  // A line that is not indented past the level continues a paragraph lazily,
  // unless a blank line separates it.
  return index > 0 && !blank(lines[index - 1]) ? 'skip' : 'stop';
}

/** Line indices of the items in the same list and level as the item on line `index`. */
function siblingRun(lines: string[], index: number): number[] {
  const item = parseListLine(lines[index])!;
  const run = [index];
  for (let line = index - 1; line >= 0; line--) {
    const step = scanStep(lines, line, item.indent, item);
    if (step === 'stop') break;
    if (step === 'sibling') run.unshift(line);
  }
  for (let line = index + 1; line < lines.length; line++) {
    const step = scanStep(lines, line, item.indent, item);
    if (step === 'stop') break;
    if (step === 'sibling') run.push(line);
  }
  return run;
}

/** Move lines right (positive) or left (negative), removing only spaces. */
function shiftLines(lines: string[], from: number, to: number, delta: number) {
  for (let line = from; line < to; line++) {
    if (blank(lines[line]) || !delta) continue;
    lines[line] = delta > 0 ? ' '.repeat(delta) + lines[line] : lines[line].slice(Math.min(-delta, leading(lines[line])));
  }
}

/** Replace an item's marker. Its nested lines move with the start of its text. */
function setMarker(lines: string[], index: number, marker: Pick<ListMarker, 'bullet' | 'number' | 'delimiter'>) {
  const item = parseListLine(lines[index])!;
  const text = markerText(marker);
  const delta = item.indent + text.length - item.markerEnd;
  if (lines[index].slice(item.indent, item.markerEnd) === text) return;
  const end = subtreeEnd(lines, index);
  lines[index] = lines[index].slice(0, item.indent) + text + lines[index].slice(item.markerEnd);
  // Only lines aligned with the item's text belong to it; lazy lines stay where they are.
  for (let line = index + 1; line < end; line++) {
    if (leading(lines[line]) >= item.contentColumn) shiftLines(lines, line, line + 1, delta);
  }
}

/** True when an ordered level repeats one number, such as `1.` on every item. */
function repeatsNumber(lines: string[], index: number): boolean {
  if (!parseListLine(lines[index])?.delimiter) return false;
  const numbers = siblingRun(lines, index).map((line) => parseListLine(lines[line])!.number);
  return numbers.length > 1 && numbers.every((value) => value === numbers[0]);
}

/**
 * Number the items of the ordered level at `index` 1, 2, 3… from its first
 * number, or repeat the first number when the level was written that way.
 */
function renumber(lines: string[], index: number, repeated: boolean) {
  if (index < 0 || index >= lines.length || !parseListLine(lines[index])?.delimiter) return;
  const run = siblingRun(lines, index);
  const first = parseListLine(lines[run[0]])!.number!;
  run.forEach((line, position) => {
    const item = parseListLine(lines[line])!;
    setMarker(lines, line, { number: repeated ? first : first + position, delimiter: item.delimiter });
  });
}

/** The item a continuation line belongs to. */
function ownerOf(lines: string[], index: number): number | undefined {
  const indent = leading(lines[index]);
  let fallback: number | undefined;
  for (let line = index; line >= 0; line--) {
    const item = parseListLine(lines[line]);
    if (!item) continue;
    if (item.indent <= indent) return line;
    fallback ??= line;
  }
  return fallback;
}

/** Keep the cursor at the same distance from the end of its line. */
function cursorFromEnd(lines: string[], offset: number) {
  const line = lineIndexAt(lines, offset);
  return { line, fromEnd: lineOffset(lines, line) + lines[line].length - offset };
}

function cursorAt(lines: string[], position: { line: number; fromEnd: number }) {
  const line = Math.min(position.line, lines.length - 1);
  return lineOffset(lines, line) + Math.max(0, lines[line].length - position.fromEnd);
}

function removeSelection(edit: ListEdit): ListEdit {
  if (edit.start === edit.end) return edit;
  const start = Math.min(edit.start, edit.end);
  const end = Math.max(edit.start, edit.end);
  return { text: edit.text.slice(0, start) + edit.text.slice(end), start, end: start };
}

/** Enter: add an item after the cursor. An empty item is outdented, or ends the list and saves it. */
export function listEnter(edit: ListEdit): ListEdit | undefined {
  const { text, start } = removeSelection(edit);
  const lines = text.split('\n');
  const index = lineIndexAt(lines, start);
  const column = start - lineOffset(lines, index);
  const line = lines[index];
  const item = parseListLine(line);
  const owner = item ? index : ownerOf(lines, index);
  if (owner === undefined) return undefined;
  const repeated = repeatsNumber(lines, owner);

  if (item && !line.slice(item.contentStart).trim() && column >= item.markerEnd) {
    if (item.indent > 0) return listOutdent({ text, start, end: start });
    if (lines.length === 1) return { text, start, end: start, commit: true };
    lines.splice(index, 1);
    renumber(lines, parseListLine(lines[index] ?? '') ? index : index - 1, repeated);
    const cursor = index > 0 ? lineOffset(lines, index - 1) + lines[index - 1].length : 0;
    return { text: lines.join('\n'), start: cursor, end: cursor, commit: true };
  }

  if (item && column < item.contentStart) {
    // At the start of an item, insert an empty item above it and keep the cursor on the text.
    lines.splice(index, 0, `${' '.repeat(item.indent)}${markerText(item)} `);
    renumber(lines, index, repeated);
    const cursor = lineOffset(lines, index + 1) + parseListLine(lines[index + 1])!.contentStart;
    return { text: lines.join('\n'), start: cursor, end: cursor };
  }

  const ownerItem = parseListLine(lines[owner])!;
  const marker = ownerItem.bullet ?? `${repeated ? ownerItem.number : ownerItem.number! + 1}${ownerItem.delimiter}`;
  lines[index] = line.slice(0, column);
  lines.splice(index + 1, 0, `${' '.repeat(ownerItem.indent)}${marker} ${line.slice(column).trimStart()}`);
  renumber(lines, index + 1, repeated);
  const cursor = lineOffset(lines, index + 1) + parseListLine(lines[index + 1])!.contentStart;
  return { text: lines.join('\n'), start: cursor, end: cursor };
}

/** Shift+Enter: continue the current item on a new line. */
export function listLineBreak(edit: ListEdit): ListEdit | undefined {
  const { text, start } = removeSelection(edit);
  const lines = text.split('\n');
  const index = lineIndexAt(lines, start);
  const owner = parseListLine(lines[index]) ? index : ownerOf(lines, index);
  if (owner === undefined) return undefined;
  const insertion = `\n${' '.repeat(parseListLine(lines[owner])!.contentColumn)}`;
  const cursor = start + insertion.length;
  return { text: text.slice(0, start) + insertion + text.slice(start).replace(/^[\t ]+/u, ''), start: cursor, end: cursor };
}

/** The items whose marker lines are in the selection, without items nested in another selected item. */
function selectedItems(lines: string[], edit: ListEdit): number[] {
  const first = lineIndexAt(lines, Math.min(edit.start, edit.end));
  let last = lineIndexAt(lines, Math.max(edit.start, edit.end));
  if (last > first && Math.max(edit.start, edit.end) === lineOffset(lines, last)) last--;
  const items: number[] = [];
  let coveredUntil = -1;
  for (let line = first; line <= last; line++) {
    if (line < coveredUntil || !parseListLine(lines[line])) continue;
    items.push(line);
    coveredUntil = subtreeEnd(lines, line);
  }
  if (!items.length) {
    const owner = ownerOf(lines, first);
    if (owner !== undefined) items.push(owner);
  }
  return items;
}

/** Tab: nest the selected items under the item before them. */
export function listIndent(edit: ListEdit): ListEdit {
  const lines = edit.text.split('\n');
  const startCursor = cursorFromEnd(lines, edit.start);
  const endCursor = cursorFromEnd(lines, edit.end);
  for (const index of selectedItems(lines, edit)) {
    const item = parseListLine(lines[index])!;
    const run = siblingRun(lines, index);
    const previousIndex = run[run.indexOf(index) - 1];
    if (previousIndex === undefined) return edit;
    const indent = parseListLine(lines[previousIndex])!.contentColumn;
    // Join the nested level right before the item, if the previous item already has one.
    let joined: number | undefined;
    for (let line = index - 1; line > previousIndex && joined === undefined; line--) {
      if (parseListLine(lines[line])?.indent === indent) joined = line;
    }
    const joinedItem = joined === undefined ? undefined : parseListLine(lines[joined])!;
    const joinedRepeated = joined !== undefined && repeatsNumber(lines, joined);
    const following = run[run.indexOf(index) + 1];
    const repeated = repeatsNumber(lines, index);
    shiftLines(lines, index, subtreeEnd(lines, index), indent - item.indent);
    if (joinedItem) {
      setMarker(lines, index, joinedItem.bullet ? { bullet: joinedItem.bullet }
        : { number: joinedItem.number! + (joinedRepeated ? 0 : 1), delimiter: joinedItem.delimiter });
    } else if (item.delimiter) setMarker(lines, index, { number: 1, delimiter: item.delimiter });
    renumber(lines, index, joinedRepeated);
    if (following !== undefined) renumber(lines, following, repeated);
  }
  return { text: lines.join('\n'), start: cursorAt(lines, startCursor), end: cursorAt(lines, endCursor) };
}

/** Shift+Tab: move the selected items out to their parent's level. */
export function listOutdent(edit: ListEdit): ListEdit {
  const lines = edit.text.split('\n');
  const startCursor = cursorFromEnd(lines, edit.start);
  const endCursor = cursorFromEnd(lines, edit.end);
  for (const index of selectedItems(lines, edit)) {
    const item = parseListLine(lines[index])!;
    let parentIndex: number | undefined;
    for (let line = index - 1; line >= 0 && parentIndex === undefined; line--) {
      const candidate = parseListLine(lines[line]);
      if (candidate && candidate.indent < item.indent) parentIndex = line;
    }
    if (parentIndex === undefined) return edit;
    const parent = parseListLine(lines[parentIndex])!;
    const parentRepeated = repeatsNumber(lines, parentIndex);
    const run = siblingRun(lines, index);
    const following = run[run.indexOf(index) + 1];
    const repeated = repeatsNumber(lines, index);
    shiftLines(lines, index, subtreeEnd(lines, index), parent.indent - item.indent);
    // The item joins its parent's list, so it takes that list's marker.
    setMarker(lines, index, parent.bullet ? { bullet: parent.bullet }
      : { number: parent.number! + (parentRepeated ? 0 : 1), delimiter: parent.delimiter });
    renumber(lines, index, parentRepeated);
    // Items that followed it now nest under it and start a new level at 1.
    if (following !== undefined) {
      const next = parseListLine(lines[following])!;
      if (next.delimiter && siblingRun(lines, following)[0] === following) setMarker(lines, following, { number: 1, delimiter: next.delimiter });
      renumber(lines, following, repeated);
    }
  }
  return { text: lines.join('\n'), start: cursorAt(lines, startCursor), end: cursorAt(lines, endCursor) };
}

/**
 * Backspace at the start of an item's text: outdent a nested item, remove an
 * empty item, or turn a top-level item into a continuation of the one above.
 * Returns undefined when the key should edit text as usual.
 */
export function listBackspace(edit: ListEdit): ListEdit | undefined {
  if (edit.start !== edit.end) return undefined;
  const lines = edit.text.split('\n');
  const index = lineIndexAt(lines, edit.start);
  const item = parseListLine(lines[index]);
  if (!item || edit.start - lineOffset(lines, index) !== item.contentStart) return undefined;
  if (item.indent > 0) return listOutdent(edit);
  // The first marker stays: without it the text would no longer be a list.
  if (index === 0) return edit;
  const run = siblingRun(lines, index);
  const previous = run[run.indexOf(index) - 1];
  const repeated = repeatsNumber(lines, index);
  if (!lines[index].slice(item.contentStart).trim()) {
    lines.splice(index, 1);
    if (previous !== undefined) renumber(lines, previous, repeated);
    const cursor = lineOffset(lines, index - 1) + lines[index - 1].length;
    return { text: lines.join('\n'), start: cursor, end: cursor };
  }
  lines[index] = lines[index].slice(item.contentStart);
  if (previous !== undefined) renumber(lines, previous, repeated);
  const cursor = lineOffset(lines, index);
  return { text: lines.join('\n'), start: cursor, end: cursor };
}
