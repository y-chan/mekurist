import { createProcessor } from '@mdx-js/mdx';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import {
  convertMarkdownAnchorsToMdx,
  locateMarkdownBlock,
  markdownBlockIds,
  markdownHtmlNodes,
  markdownObjects,
  markdownTextSignature,
  parseMarkdown,
} from './markdown-text.js';

const mdxParser = createProcessor({ format: 'mdx', remarkPlugins: [remarkFrontmatter, remarkGfm, remarkMath] });

/** Object IDs written by the editor. They are also safe inside a JSX string attribute. */
export const SAFE_OBJECT_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

interface AstNode {
  type: string;
  name?: string | null;
  value?: unknown;
  attributes?: AstNode[];
  children?: AstNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

export interface JsxObject {
  id: string;
  name: string;
  /** Offsets into the source, including a leading BOM. */
  start: number;
  end: number;
  flow: boolean;
  idAttribute: { start: number; end: number };
  nestedIds: string[];
}

function parseMdx(source: string): { tree: AstNode; bom: number } {
  const bom = Number(source.startsWith('﻿'));
  return { tree: mdxParser.parse(source.slice(bom)) as AstNode, bom };
}

function literalId(node: AstNode): { value: string; attribute: AstNode } | undefined {
  for (const attribute of node.attributes ?? []) {
    if (attribute.type === 'mdxJsxAttribute' && (attribute.name === 'id' || attribute.name === 'data-object-id') &&
        typeof attribute.value === 'string' && attribute.value.trim()) {
      return { value: attribute.value, attribute };
    }
  }
  return undefined;
}

function collectJsxObjects(tree: AstNode, bom: number): JsxObject[] {
  const objects: JsxObject[] = [];
  const visit = (node: AstNode, owners: JsxObject[]) => {
    let nextOwners = owners;
    if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
      const id = literalId(node);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const attributeStart = id?.attribute.position?.start.offset;
      const attributeEnd = id?.attribute.position?.end.offset;
      if (id && start !== undefined && end !== undefined && attributeStart !== undefined && attributeEnd !== undefined) {
        for (const owner of owners) owner.nestedIds.push(id.value);
        const object: JsxObject = {
          id: id.value,
          name: node.name ?? '',
          start: start + bom,
          end: end + bom,
          flow: node.type === 'mdxJsxFlowElement',
          idAttribute: { start: attributeStart + bom, end: attributeEnd + bom },
          nestedIds: [],
        };
        objects.push(object);
        nextOwners = [...owners, object];
      }
    }
    for (const child of node.children ?? []) visit(child, nextOwners);
  };
  visit(tree, []);
  return objects;
}

/** JSX elements in an MDX slide that have a literal object ID. */
export function listJsxObjects(source: string): JsxObject[] {
  const { tree, bom } = parseMdx(source);
  return collectJsxObjects(tree, bom);
}

/** Every object ID used by a slide's source: JSX IDs and Markdown block IDs. */
export function sourceObjectIds(source: string, slideId: string, format: 'md' | 'mdx'): Set<string> {
  const ids = new Set(format === 'mdx' ? listJsxObjects(source).map((object) => object.id) : []);
  for (const id of markdownBlockIds(source, slideId, format)) ids.add(id);
  return ids;
}

/** Choose `base`, or `base-2`, `base-3`… when it is already taken. */
export function uniqueObjectId(base: string, taken: Set<string>): string {
  const stem = SAFE_OBJECT_ID.test(base) ? base.slice(0, 56) : 'object';
  if (!taken.has(stem)) return stem;
  for (let suffix = 2; ; suffix++) {
    const candidate = `${stem}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Append a block of MDX after the slide's last content, keeping its trailing whitespace. */
export function appendSource(source: string, snippet: string): string {
  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
  const trailing = /\s*$/u.exec(source)![0];
  const body = source.slice(0, source.length - trailing.length);
  const block = snippet.replace(/\r\n?|\n/gu, lineEnding).trim();
  const separator = body.replace(/^﻿/u, '') ? `${lineEnding}${lineEnding}` : '';
  return `${body}${separator}${block}${trailing.includes('\n') ? trailing : lineEnding}`;
}

/** Remove one object, its anchor comment and the blank line it leaves behind. */
export function removeObjectSource(source: string, objectId: string, slideId: string, format: 'md' | 'mdx'): string {
  let range: { start: number; end: number } | undefined;
  if (format === 'mdx') {
    const matches = listJsxObjects(source).filter((object) => object.id === objectId);
    if (matches.length > 1) throw new Error(`Object "${objectId}" is not unique in this slide.`);
    if (matches[0]) range = matches[0];
  }
  if (!range) {
    const block = locateMarkdownBlock(source, slideId, objectId, format);
    if (block) range = { start: block.start, end: block.end };
  }
  if (!range) throw new Error(`Object "${objectId}" was not found in the slide source.`);
  return removeRange(source, range.start, range.end);
}

/** Remove a range. When it fills whole lines, also remove those lines and one blank separator. */
function removeRange(source: string, start: number, end: number): string {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  const newline = source.indexOf('\n', end);
  const lineEnd = newline === -1 ? source.length : newline + 1;
  const ownsLines = !source.slice(lineStart, start).replace(/^﻿/u, '').trim() && !source.slice(end, lineEnd).trim();
  if (!ownsLines) return source.slice(0, start) + source.slice(end);
  const bom = source.startsWith('﻿') ? '﻿' : '';
  const before = source.slice(bom.length, Math.max(lineStart, bom.length));
  const after = source.slice(lineEnd);
  // Keep one of the blank-line separators that surrounded the removed block.
  const trailing = /(?:[\t ]*\r?\n)*$/u.exec(before)!;
  let beforeContent = before.slice(0, trailing.index);
  let beforeBlank = trailing[0];
  if (beforeContent) {
    const ownLineEnding = /^[\t ]*\r?\n/u.exec(beforeBlank)?.[0] ?? '';
    beforeContent += ownLineEnding;
    beforeBlank = beforeBlank.slice(ownLineEnding.length);
  }
  const afterBlank = /^(?:[\t ]*\r?\n)*/u.exec(after)![0];
  const afterContent = after.slice(afterBlank.length);
  if (!afterContent) return bom + beforeContent;
  if (!beforeContent) return bom + afterContent;
  return bom + beforeContent + (beforeBlank.length >= afterBlank.length ? beforeBlank : afterBlank) + afterContent;
}

/** Return the exact source of one JSX object or Markdown block. */
export function readObjectSource(source: string, objectId: string, slideId: string, format: 'md' | 'mdx'): string {
  if (format === 'mdx') {
    const matches = listJsxObjects(source).filter((object) => object.id === objectId);
    if (matches.length === 1) return source.slice(matches[0].start, matches[0].end);
  }
  const block = locateMarkdownBlock(source, slideId, objectId, format);
  if (!block) throw new Error(`Object "${objectId}" was not found in the slide source.`);
  return source.slice(block.contentStart, block.end);
}

/** A copied object: its ID and its exact source, without a Markdown anchor comment. */
export interface ObjectSource {
  id: string;
  start: number;
  end: number;
  snippet: string;
}

/** Source ranges of every JSX object and Markdown block, keyed by ID. */
function objectRanges(source: string, slideId: string, format: 'md' | 'mdx') {
  const jsx = new Map<string, JsxObject[]>();
  if (format === 'mdx') {
    for (const object of listJsxObjects(source)) jsx.set(object.id, [...(jsx.get(object.id) ?? []), object]);
  }
  const { tree, bom } = parseMarkdown(source, format);
  const markdown = new Map<string, { start: number; end: number }>();
  for (const { node, id } of markdownObjects(tree, slideId)) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) markdown.set(id, { start: start + bom, end: end + bom });
  }
  return { jsx, markdown };
}

/**
 * Read several objects at once, like readObjectSource, in source order. An
 * object inside another requested object is left out because the outer
 * object's source already contains it.
 */
export function readObjectSources(source: string, objectIds: readonly string[], slideId: string, format: 'md' | 'mdx'): ObjectSource[] {
  const { jsx, markdown } = objectRanges(source, slideId, format);
  const found = [...new Set(objectIds)].map((id) => {
    const matches = jsx.get(id) ?? [];
    const range = matches.length === 1 ? matches[0] : markdown.get(id);
    if (!range) throw new Error(`Object "${id}" was not found in the slide source.`);
    return { id, start: range.start, end: range.end };
  }).sort((left, right) => left.start - right.start || right.end - left.end);
  const outer: ObjectSource[] = [];
  for (const range of found) {
    const container = outer.at(-1);
    if (container && range.start >= container.start && range.end <= container.end) continue;
    outer.push({ ...range, snippet: source.slice(range.start, range.end) });
  }
  return outer;
}

/**
 * Every object ID of a slide's source in source order: JSX objects, and
 * Markdown blocks that do not contain one (MDX reads a one-line JSX element as
 * a paragraph around it).
 */
export function orderedObjectIds(source: string, slideId: string, format: 'md' | 'mdx'): string[] {
  const { jsx, markdown } = objectRanges(source, slideId, format);
  const elements = [...jsx.values()].flat();
  const ranges = [
    ...elements.map((object) => ({ id: object.id, start: object.start })),
    ...[...markdown]
      .filter(([, range]) => !elements.some((object) => object.start >= range.start && object.end <= range.end))
      .map(([id, range]) => ({ id, start: range.start })),
  ];
  return [...new Set(ranges.sort((left, right) => left.start - right.start).map((range) => range.id))];
}

/**
 * Validate copied MDX before pasting it. A snippet is either Markdown with no
 * object IDs or exactly one JSX element whose literal ID can be renamed.
 */
export function prepareSnippet(snippet: string): { text: string; id?: string; rename(id: string): string } {
  const text = snippet.replace(/\r\n?/gu, '\n').trim();
  if (!text || text.length > 200_000) throw new Error('The copied content is empty or too large.');
  const { tree } = parseMdx(text);
  if ((tree.children ?? []).some((node) => node.type === 'mdxjsEsm')) throw new Error('Copied content cannot contain imports or exports.');
  const objects = collectJsxObjects(tree, 0);
  if (!objects.length) return { text, rename: () => text };
  const top = tree.children ?? [];
  const [element] = objects;
  if (top.length !== 1 || objects.length !== 1 || element.start !== 0 || element.end !== text.length) {
    throw new Error('Copy one object at a time.');
  }
  return {
    text,
    id: element.id,
    rename: (id: string) => `${text.slice(0, element.idAttribute.start)}id="${id}"${text.slice(element.idAttribute.end)}`,
  };
}

/**
 * Convert a Markdown slide to MDX so it can hold components. The conversion is
 * refused when MDX would read any text block differently.
 */
export function convertMarkdownToMdx(source: string): string {
  if (markdownHtmlNodes(source).length) {
    throw new Error('This Markdown slide contains raw HTML. Rename it to .mdx and adjust the HTML before adding objects.');
  }
  const converted = convertMarkdownAnchorsToMdx(source);
  let mdxSignature: string[];
  try {
    mdxSignature = markdownTextSignature(converted, 'mdx');
  } catch {
    throw new Error('This Markdown slide is not valid MDX. Rename it to .mdx and fix the source before adding objects.');
  }
  if (mdxSignature.join('\0') !== markdownTextSignature(source, 'md').join('\0')) {
    throw new Error('This Markdown slide would change as MDX. Rename it to .mdx and check the source before adding objects.');
  }
  return converted;
}

/** Parse the source to make sure an edit left valid MDX. */
export function assertParsable(source: string, format: 'md' | 'mdx'): void {
  if (format === 'mdx') parseMdx(source);
}
