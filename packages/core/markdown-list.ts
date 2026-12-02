import { markdownObjects, parseMarkdown, type MarkdownNode } from './markdown-text.js';
import { appendSource } from './objects.js';

/**
 * Source edits that add a Markdown list or change a top-level block between a
 * paragraph, a bulleted list and a numbered list.
 *
 * Each edit replaces the block's own lines and nothing else. The result is
 * parsed again and refused unless the other blocks and the text of the edited
 * one are unchanged, so an edit never merges a list into its neighbour, turns
 * text into a heading or drops a nested block. Markers follow the style the
 * slide already uses (`-`, `*` or `+`; `1.` or `1)`), and continuation lines
 * move with the item text when a marker changes width.
 */

export type ListConversion = 'bulleted' | 'numbered' | 'paragraphs';
type Format = 'md' | 'mdx';

export function isListConversion(value: unknown): value is ListConversion {
  return value === 'bulleted' || value === 'numbered' || value === 'paragraphs';
}

const BULLETS = ['-', '*', '+'] as const;
const DELIMITERS = ['.', ')'] as const;
const MARKER = /^(?:[-*+]|\d{1,9}[.)])/u;
const NEWLINE = /(\r\n|\n|\r)/u;

/** The node without positions or editor data, to compare two parses. */
function shape(node: MarkdownNode, ignoreListKind = false): string {
  const copy = ignoreListKind ? { ...node, ordered: undefined, start: undefined } : node;
  return JSON.stringify(copy, (key, value: unknown) => key === 'position' || key === 'data' ? undefined : value);
}

const offsets = (node: MarkdownNode, bom: number) => ({ start: node.position!.start.offset! + bom, end: node.position!.end.offset! + bom });

/** The first marker of this kind used in the slide, then the other choices. */
function markerChoices(source: string, tree: MarkdownNode, bom: number, ordered: boolean, exclude?: MarkdownNode): string[] {
  let found: string | undefined;
  const visit = (node: MarkdownNode) => {
    if (found) return;
    if (node.type === 'list' && node !== exclude && Boolean(node.ordered) === ordered && node.children?.[0]?.position) {
      const marker = MARKER.exec(source.slice(offsets(node.children[0], bom).start))?.[0];
      found = marker && (ordered ? marker.slice(-1) : marker);
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  const all: readonly string[] = ordered ? DELIMITERS : BULLETS;
  return [...new Set([...(found ? [found] : []), ...all])];
}

const leadingSpaces = (line: string) => /^ */u.exec(line)![0].length;

/**
 * Move the lines after the first one right (positive) or left (negative).
 * Only lines indented at least `minimum` move; lazy continuation lines stay.
 */
function shiftFollowingLines(text: string, delta: number, minimum: number): string {
  if (!delta) return text;
  const parts = text.split(NEWLINE);
  for (let index = 2; index < parts.length; index += 2) {
    const line = parts[index];
    if (!line.trim() || leadingSpaces(line) < minimum) continue;
    parts[index] = delta > 0 ? ' '.repeat(delta) + line : line.slice(Math.min(-delta, leadingSpaces(line)));
  }
  return parts.join('');
}

interface Parsed {
  tree: MarkdownNode;
  bom: number;
  blocks: ReturnType<typeof markdownObjects>;
}

function parse(source: string, slideId: string, format: Format): Parsed {
  const { tree, bom } = parseMarkdown(source, format);
  return { tree, bom, blocks: markdownObjects(tree, slideId) };
}

/**
 * Check that `after` equals `before` except that root child `index` became
 * `replacement.length` children matching `replacement`.
 */
function sameExcept(before: MarkdownNode, after: MarkdownNode, index: number, replacement: ((node: MarkdownNode) => boolean)[]): boolean {
  const old = before.children ?? [];
  const next = after.children ?? [];
  if (next.length !== old.length - 1 + replacement.length) return false;
  for (let position = 0; position < index; position++) if (shape(old[position]) !== shape(next[position])) return false;
  for (let position = index + 1; position < old.length; position++) {
    if (shape(old[position]) !== shape(next[position - 1 + replacement.length])) return false;
  }
  return replacement.every((matches, offset) => matches(next[index + offset]));
}

/** Old ID → new ID for blocks whose position-based ID changes after an edit that adds blocks. */
function renamedBlocks(before: Parsed, after: Parsed, position: number, added: number): Record<string, string> {
  const renamed: Record<string, string> = {};
  before.blocks.forEach((block, index) => {
    if (index === position) return;
    const next = after.blocks[index < position ? index : index + added];
    if (next && next.id !== block.id) renamed[block.id] = next.id;
  });
  return renamed;
}

/** Append a bulleted list with one item after the slide's content. */
export function appendMarkdownList(source: string, slideId: string, format: Format, text = 'Item'): { source: string; objectId: string } {
  const before = parse(source, slideId, format);
  for (const bullet of markerChoices(source, before.tree, before.bom, false)) {
    const updated = appendSource(source, `${bullet} ${text}`);
    const after = parse(updated, slideId, format);
    const last = after.blocks.at(-1);
    if (after.blocks.length === before.blocks.length + 1 && last?.node.type === 'list' && !last.node.ordered &&
        last.node.children?.length === 1 &&
        before.blocks.every((block, index) => shape(block.node) === shape(after.blocks[index].node))) {
      return { source: updated, objectId: last.id };
    }
  }
  throw new Error('A list cannot be added after the last block of this slide. Check the end of the slide source.');
}

export interface ListConversionResult {
  source: string;
  /** The ID of the converted block (the first paragraph when a list becomes paragraphs). */
  objectId: string;
  /** Blocks after a list that became several paragraphs move down, which changes unanchored IDs. */
  renamed: Record<string, string>;
}

/**
 * Turn the top-level paragraph or list `objectId` into a bulleted list, a
 * numbered list, or paragraphs. Converting to the current kind changes nothing.
 */
export function convertMarkdownBlock(
  source: string,
  slideId: string,
  objectId: string,
  to: ListConversion,
  format: Format,
): ListConversionResult {
  const before = parse(source, slideId, format);
  const position = before.blocks.findIndex((block) => block.id === objectId);
  const node = before.blocks[position]?.node;
  if (!node) throw new Error(`Object "${objectId}" was not found in the slide source.`);
  const unchanged = { source, objectId, renamed: {} };
  const index = before.tree.children!.indexOf(node);
  const { start, end } = offsets(node, before.bom);
  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
  const refuse = () => new Error('This block cannot be converted without changing other content. Edit it in the source file.');

  if (node.type === 'paragraph') {
    if (to === 'paragraphs') return unchanged;
    const ordered = to === 'numbered';
    const original = source.slice(start, end);
    for (const choice of markerChoices(source, before.tree, before.bom, ordered)) {
      const marker = ordered ? `1${choice}` : choice;
      const replacement = `${marker} ${shiftFollowingLines(original, marker.length + 1, 0)}`;
      const updated = source.slice(0, start) + replacement + source.slice(end);
      const after = parse(updated, slideId, format);
      const isItem = (list: MarkdownNode) => list.type === 'list' && Boolean(list.ordered) === ordered && list.children?.length === 1 &&
        list.children[0].children?.length === 1 && shape(list.children[0].children[0]) === shape(node);
      if (sameExcept(before.tree, after.tree, index, [isItem])) return { source: updated, objectId: after.blocks[position].id, renamed: {} };
    }
    throw refuse();
  }

  if (node.type !== 'list') throw new Error('Choose a Markdown paragraph or list.');
  const items = node.children ?? [];
  const lineStart = Math.max(source.lastIndexOf('\n', start - 1) + 1, before.bom);
  const indent = source.slice(lineStart, start);

  if (to === 'paragraphs') {
    const paragraphs = items.flatMap((item) => {
      if (item.checked !== null && item.checked !== undefined) throw new Error('Task list items cannot become paragraphs. Edit them in the source file.');
      if ((item.children ?? []).some((child) => child.type !== 'paragraph')) {
        throw new Error('Only lists whose items hold plain text can become paragraphs. Move nested lists and other blocks out first.');
      }
      return item.children ?? [];
    });
    if (!paragraphs.length) throw new Error('This list has no text to keep.');
    const text = paragraphs.map((paragraph) => {
      const range = offsets(paragraph, before.bom);
      return source.slice(range.start, range.end).replace(/(\r\n|\n|\r)[\t ]+/gu, '$1');
    }).join(lineEnding + lineEnding);
    const updated = source.slice(0, /^[\t ]*$/u.test(indent) ? lineStart : start) + text + source.slice(end);
    const after = parse(updated, slideId, format);
    if (!sameExcept(before.tree, after.tree, index, paragraphs.map((paragraph) => (next: MarkdownNode) => shape(next) === shape(paragraph)))) {
      throw refuse();
    }
    return { source: updated, objectId: after.blocks[position].id, renamed: renamedBlocks(before, after, position, paragraphs.length - 1) };
  }

  const ordered = to === 'numbered';
  if (Boolean(node.ordered) === ordered) return unchanged;
  for (const choice of markerChoices(source, before.tree, before.bom, ordered, node)) {
    let updated = source;
    // Replace markers from the last item, so earlier offsets stay valid.
    for (let position = items.length - 1; position >= 0; position--) {
      const range = offsets(items[position], before.bom);
      const old = MARKER.exec(source.slice(range.start))?.[0];
      if (!old) throw refuse();
      const marker = ordered ? `${position + 1}${choice}` : choice;
      const column = range.start - (source.lastIndexOf('\n', range.start - 1) + 1);
      const gap = /^[\t ]*/u.exec(source.slice(range.start + old.length, range.end))![0];
      const contentColumn = column + old.length + (gap.length >= 1 && gap.length <= 4 && !gap.includes('\t') ? gap.length : 1);
      const rest = shiftFollowingLines(source.slice(range.start + old.length, range.end), marker.length - old.length, contentColumn);
      updated = updated.slice(0, range.start) + marker + rest + updated.slice(range.end);
    }
    const after = parse(updated, slideId, format);
    const isList = (list: MarkdownNode) => list.type === 'list' && Boolean(list.ordered) === ordered &&
      (!ordered || list.start === 1) && shape(list, true) === shape(node, true);
    if (sameExcept(before.tree, after.tree, index, [isList])) return { source: updated, objectId: after.blocks[position].id, renamed: {} };
  }
  throw refuse();
}
