import { createHash } from 'node:crypto';
import { createProcessor } from '@mdx-js/mdx';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

export interface MarkdownNode {
  type: string;
  depth?: number;
  value?: string;
  /** Lists: numbered or bulleted, and the first number. List items: task state. */
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hProperties?: Record<string, unknown> };
}

const parser = createProcessor({ format: 'md', remarkPlugins: [remarkFrontmatter, remarkGfm, remarkMath] });
const mdxParser = createProcessor({ format: 'mdx', remarkPlugins: [remarkFrontmatter, remarkGfm, remarkMath] });
const editableKinds = new Set(['heading', 'paragraph', 'tableCell']);

/**
 * Editable text targets in document order. A top-level list is one target that
 * is edited as its Markdown lines, so the paragraphs inside it are not
 * targets of their own. Lists inside blockquotes or components keep their
 * paragraphs as separate targets. `lists: false` returns every paragraph, as
 * before lists were editable; it is used to compare two parses.
 */
function textTargets(tree: MarkdownNode, lists = true) {
  const targets: MarkdownNode[] = [];
  function visit(node: MarkdownNode, parent?: MarkdownNode) {
    if (lists && node.type === 'list' && parent === tree) {
      targets.push(node);
      return;
    }
    if (editableKinds.has(node.type)) targets.push(node);
    for (const child of node.children ?? []) visit(child, node);
  }
  visit(tree);
  return targets;
}

const markdownAnchorPattern = /^<!-- mekurist:object (md-block-[a-f0-9]{24}) -->$/u;
const mdxAnchorPattern = /^\/\*\s*mekurist:object (md-block-[a-f0-9]{24})\s*\*\/$/u;
const movableKinds = new Set(['heading', 'paragraph', 'table', 'blockquote', 'list', 'thematicBreak']);

function anchorId(node: MarkdownNode | undefined): string | undefined {
  if (node?.type === 'html') return markdownAnchorPattern.exec(node.value ?? '')?.[1];
  if (node?.type === 'mdxFlowExpression') return mdxAnchorPattern.exec(node.value ?? '')?.[1];
  return undefined;
}

/** Top-level blocks that can be placed on the canvas, with their object IDs. */
export function markdownObjects(tree: MarkdownNode, slideId: string) {
  const children = tree.children ?? [];
  const seen = new Set<string>();
  const reserved = new Set(children.map((node) => anchorId(node)));
  let ordinal = 0;
  return children.flatMap((node, index) => {
    if (!movableKinds.has(node.type)) return [];
    const position = ordinal++;
    const previous = children[index - 1];
    const anchor = anchorId(previous);
    if (anchor && seen.has(anchor)) throw new Error(`Duplicate Markdown placement ID "${anchor}".`);
    let id = anchor;
    for (let salt = 0; !id; salt++) {
      const hash = createHash('sha256').update(JSON.stringify([slideId, position, salt])).digest('hex');
      const candidate = `md-block-${hash.slice(0, 24)}`;
      if (!seen.has(candidate) && !reserved.has(candidate)) id = candidate;
    }
    seen.add(id);
    return [{ node, id, anchored: Boolean(anchor) }];
  });
}

export function parseMarkdown(source: string, format: 'md' | 'mdx') {
  const bom = Number(source.startsWith('﻿'));
  return { bom, tree: (format === 'md' ? parser : mdxParser).parse(source.slice(bom)) as MarkdownNode };
}

/** IDs of the top-level Markdown blocks that can be placed on the canvas. */
export function markdownBlockIds(source: string, slideId: string, format: 'md' | 'mdx' = 'md'): string[] {
  return markdownObjects(parseMarkdown(source, format).tree, slideId).map(({ id }) => id);
}

/**
 * Source range of one movable Markdown block. `start` includes its anchor
 * comment; `contentStart` is where the block itself begins.
 */
export function locateMarkdownBlock(source: string, slideId: string, id: string, format: 'md' | 'mdx' = 'md') {
  const { tree, bom } = parseMarkdown(source, format);
  const children = tree.children ?? [];
  const match = markdownObjects(tree, slideId).find((object) => object.id === id);
  const contentStart = match?.node.position?.start.offset;
  const end = match?.node.position?.end.offset;
  if (!match || contentStart === undefined || end === undefined) return undefined;
  const previous = children[children.indexOf(match.node) - 1];
  const anchorStart = match.anchored ? previous?.position?.start.offset : undefined;
  return { start: (anchorStart ?? contentStart) + bom, contentStart: contentStart + bom, end: end + bom };
}

/** The kind and text of each editable Markdown target, used to compare two parses. */
export function markdownTextSignature(source: string, format: 'md' | 'mdx'): string[] {
  return markdownRanges(source, format, false).map(({ kind, depth, text }) => `${kind}:${depth ?? ''}:${text}`);
}

/** HTML nodes in a Markdown file that MDX would not accept, apart from object anchors. */
export function markdownHtmlNodes(source: string): string[] {
  const { tree } = parseMarkdown(source, 'md');
  const found: string[] = [];
  const visit = (node: MarkdownNode) => {
    if (node.type === 'html' && !markdownAnchorPattern.test(node.value ?? '')) found.push(node.value ?? '');
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return found;
}

/** Rewrite Markdown object anchors as MDX comments. */
export function convertMarkdownAnchorsToMdx(source: string): string {
  return source.replace(/^<!-- mekurist:object (md-block-[a-f0-9]{24}) -->$/gmu, '{/* mekurist:object $1 */}');
}

export function markMarkdownTargets(slideId: string) {
  return () => (tree: MarkdownNode) => {
    textTargets(tree).forEach((node, index) => {
      node.data ??= {};
      node.data.hProperties = {
        ...node.data.hProperties,
        'data-text-target': `markdown:${index}`,
        'data-text-kind': node.type,
      };
    });
    for (const { node, id, anchored } of markdownObjects(tree, slideId)) {
      node.data ??= {};
      node.data.hProperties = {
        ...node.data.hProperties,
        'data-object-id': id,
        'data-markdown-placement': anchored ? 'anchored' : 'flow',
      };
    }
  };
}

/** Give moved Markdown blocks persistent IDs without changing any visible content. */
export function anchorMarkdownObjects(
  source: string,
  slideId: string,
  positionedIds: Set<string>,
  format: 'md' | 'mdx' = 'md',
): string {
  const bom = Number(source.startsWith('\uFEFF'));
  const tree = (format === 'md' ? parser : mdxParser).parse(source.slice(bom)) as MarkdownNode;
  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
  const comment = format === 'md'
    ? (id: string) => `<!-- mekurist:object ${id} -->`
    : (id: string) => `{/* mekurist:object ${id} */}`;
  let updated = source;
  for (const { node, id, anchored } of markdownObjects(tree, slideId).reverse()) {
    const offset = node.position?.start.offset;
    if (anchored || !positionedIds.has(id) || offset === undefined) continue;
    const start = source.lastIndexOf('\n', offset + bom - 1) + 1;
    const insertion = Math.max(start, bom);
    updated = updated.slice(0, insertion) + `${comment(id)}${lineEnding}${lineEnding}` + updated.slice(insertion);
  }
  return updated;
}

function markdownRanges(source: string, format: 'md' | 'mdx' = 'md', lists = true) {
  const bom = Number(source.startsWith('\uFEFF'));
  const tree = (format === 'md' ? parser : mdxParser).parse(source.slice(bom)) as MarkdownNode;
  return textTargets(tree, lists).map((node) => {
    let start = node.position!.start.offset! + bom;
    let end = node.position!.end.offset! + bom;
    const original = source.slice(start, end);
    const kind = node.type;
    let separator = '';

    if (kind === 'heading') {
      const marker = /^#{1,6}(?:[\t ]+|(?=$))/u.exec(original);
      if (marker) {
        start += marker[0].length;
        if (start === end && !/[\t ]$/u.test(marker[0])) separator = ' ';
        const closing = /^[\t ]*#+[\t ]*$/u.test(source.slice(start, end))
          ? source.slice(start, end) : /[\t ]+#+[\t ]*$/u.exec(source.slice(start, end))?.[0];
        if (closing) {
          end -= closing.length;
          if (start === end) separator = ' ';
        }
      } else {
        end -= /(?:\r\n|\r|\n)[\t ]*(?:=+|-+)[\t ]*$/u.exec(original)?.[0].length ?? 0;
      }
    } else if (kind === 'list') {
      // Include the indentation before the first marker, so every line keeps its own.
      const lineStart = Math.max(source.lastIndexOf('\n', start - 1) + 1, bom);
      if (!source.slice(lineStart, start).trim()) start = lineStart;
    } else if (kind === 'tableCell') {
      if (original.startsWith('|')) start++;
      if (end > start && /(?:^|[^\\])(?:\\\\)*\|$/u.test(source.slice(start, end))) end--;
      const value = source.slice(start, end);
      start += /^[\t ]*/u.exec(value)![0].length;
      end -= /[\t ]*$/u.exec(source.slice(start, end))![0].length;
    }

    return { start, end, text: source.slice(start, end), kind, depth: node.depth, separator };
  });
}

function targetIndex(id: string) {
  if (!/^markdown:\d+$/u.test(id)) throw new Error('Choose a Markdown text block or table cell.');
  return Number(id.slice('markdown:'.length));
}

export function readMarkdownText(source: string, id: string, format: 'md' | 'mdx' = 'md'): { text: string } {
  const range = markdownRanges(source, format)[targetIndex(id)];
  if (!range) throw new Error('This Markdown text no longer exists.');
  return { text: range.text };
}

export function replaceMarkdownText(source: string, id: string, text: string, format: 'md' | 'mdx' = 'md'): string {
  const index = targetIndex(id);
  const before = markdownRanges(source, format);
  const target = before[index];
  if (!target) throw new Error('This Markdown text no longer exists.');
  if (text === target.text) return source;
  if (text.includes('\0') || !text.isWellFormed()) throw new Error('Enter valid Markdown text.');
  const isList = target.kind === 'list';
  if (target.kind !== 'paragraph' && !isList && /[\r\n]/u.test(text)) throw new Error('Headings and table cells use a single line.');
  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
  let value = target.kind === 'tableCell'
    ? text.trim().replace(/(\\*)\|/gu, (_, slashes: string) => slashes + (slashes.length % 2 ? '|' : '\\|'))
    : text.replace(/\r\n?|\n/gu, lineEnding);
  if (isList) {
    // Blank lines and spaces after the last item are not part of the list.
    value = value.replace(/\s+$/u, '');
    if (!value.trim()) throw new Error('Keep at least one list item. To remove the list, select it and press Delete.');
    if (value === target.text) return source;
  }
  const suffix = target.separator && target.end < source.length && source[target.end] === '#' ? ' ' : '';
  const updated = source.slice(0, target.start) + target.separator + value + suffix + source.slice(target.end);
  const after = markdownRanges(updated, format);
  if (after.length !== before.length || before.some((range, i) =>
    range.kind !== after[i].kind || range.depth !== after[i].depth || (i !== index && range.text !== after[i].text)) ||
    (isList && movableBlockKinds(updated, format).join() !== movableBlockKinds(source, format).join())) {
    throw new Error(isList
      ? 'Keep this as one list: start every item with the same kind of marker and keep other blocks out of it. Edit structural changes in the source file.'
      : 'Keep this as a single Markdown block or table cell. Edit structural changes in the source file.');
  }
  return updated;
}

/** Node types of the top-level blocks that can be placed on the canvas, in order. */
function movableBlockKinds(source: string, format: 'md' | 'mdx'): string[] {
  return (parseMarkdown(source, format).tree.children ?? []).filter((node) => movableKinds.has(node.type)).map((node) => node.type);
}
