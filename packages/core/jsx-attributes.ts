/**
 * Literal JSX attribute edits. The GUI changes a component prop such as
 * `head="both"` by replacing the parser's source range of that one attribute,
 * so comments, expressions, formatting and every other byte stay as written.
 * Attributes written as expressions, and elements that spread props, are
 * refused: their value is code, and only the source file can change it.
 */
import { createProcessor } from '@mdx-js/mdx';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

const parser = createProcessor({ format: 'mdx', remarkPlugins: [remarkFrontmatter, remarkGfm, remarkMath] });

/** Attribute names the editor may write: identifiers, optionally with dashes like `aria-label`. */
const ATTRIBUTE_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)*$/u;
/** Identity and props that cannot be a string. */
const PROTECTED_ATTRIBUTES = new Set(['id', 'data-object-id', 'key', 'ref', 'style', 'children', 'dangerouslySetInnerHTML']);
const MAX_VALUE_LENGTH = 500;

interface Position { start: { offset?: number }; end: { offset?: number } }

interface AttributeNode {
  type: string;
  name?: string;
  value?: unknown;
  position?: Position;
}

interface AstNode {
  type: string;
  name?: string | null;
  attributes?: AttributeNode[];
  children?: AstNode[];
  position?: Position;
}

/** A literal attribute value; `true` is a bare boolean attribute such as `<X hidden />`. */
export type LiteralValue = string | true;

/** Literal attributes of one element, and the names of those written as expressions. */
export interface ElementAttributes {
  name: string;
  literal: Record<string, LiteralValue>;
  expressions: string[];
  /** The element spreads props (`{...props}`), so any prop may come from code. */
  spread: boolean;
}

export class LiteralAttributeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiteralAttributeError';
  }
}

function parse(source: string): { tree: AstNode; bom: number } {
  const bom = Number(source.startsWith('\uFEFF'));
  return { tree: parser.parse(source.slice(bom)) as AstNode, bom };
}

function hasLiteralId(node: AstNode, objectId: string): boolean {
  return (node.attributes ?? []).some((attribute) => attribute.type === 'mdxJsxAttribute' &&
    (attribute.name === 'id' || attribute.name === 'data-object-id') && attribute.value === objectId);
}

function findElement(tree: AstNode, objectId: string): AstNode {
  const matches: AstNode[] = [];
  const visit = (node: AstNode) => {
    if ((node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') && hasLiteralId(node, objectId)) matches.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  if (!matches.length) throw new LiteralAttributeError(`Object "${objectId}" was not found in the slide source.`);
  if (matches.length > 1) throw new LiteralAttributeError(`Object "${objectId}" is not unique in this slide.`);
  return matches[0];
}

function describe(element: AstNode): ElementAttributes {
  const result: ElementAttributes = { name: element.name ?? '', literal: {}, expressions: [], spread: false };
  for (const attribute of element.attributes ?? []) {
    if (attribute.type === 'mdxJsxExpressionAttribute') result.spread = true;
    else if (attribute.type === 'mdxJsxAttribute' && attribute.name) {
      if (typeof attribute.value === 'string') result.literal[attribute.name] = attribute.value;
      else if (attribute.value === null || attribute.value === undefined) result.literal[attribute.name] = true;
      else result.expressions.push(attribute.name);
    }
  }
  return result;
}

function offsets(node: AttributeNode, bom: number): { start: number; end: number } {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) throw new LiteralAttributeError('The attribute has no source position.');
  return { start: start + bom, end: end + bom };
}

/** Read the attributes of the JSX element with a literal `id` (or `data-object-id`). */
export function readElementAttributes(source: string, objectId: string): ElementAttributes {
  return describe(findElement(parse(source).tree, objectId));
}

function assertEditable(name: string, value: string | null): void {
  if (!ATTRIBUTE_NAME.test(name) || name.length > 64) throw new LiteralAttributeError(`"${name}" is not an attribute name the editor can write.`);
  if (PROTECTED_ATTRIBUTES.has(name) || /^on[A-Z]/u.test(name)) throw new LiteralAttributeError(`The "${name}" attribute cannot be changed here.`);
  if (value === null) return;
  if (typeof value !== 'string' || value.length > MAX_VALUE_LENGTH) throw new LiteralAttributeError(`The value of "${name}" is too long.`);
  // A double-quoted JSX string cannot hold `"`; `&` could read as a character reference.
  if (/["&\p{Cc}\u2028\u2029]/u.test(value)) throw new LiteralAttributeError(`The value of "${name}" contains a character that cannot be written as a literal.`);
}

/**
 * Set (or with `null`, remove) one literal string attribute on the element
 * with the given object ID and return the new source. Only that attribute's
 * source range changes; a new attribute goes after the last one.
 */
export function setLiteralAttribute(source: string, objectId: string, name: string, value: string | null): string {
  assertEditable(name, value);
  const { tree, bom } = parse(source);
  const element = findElement(tree, objectId);
  const before = describe(element);
  if (before.spread) {
    throw new LiteralAttributeError(`<${before.name}> spreads props from an expression. Change "${name}" in the source file.`);
  }
  if (before.expressions.includes(name)) {
    throw new LiteralAttributeError(`"${name}" on <${before.name}> is an expression. Change it in the source file.`);
  }
  const attributes = (element.attributes ?? []).filter((attribute) => attribute.type === 'mdxJsxAttribute');
  const matches = attributes.filter((attribute) => attribute.name === name);
  if (matches.length > 1) throw new LiteralAttributeError(`<${before.name}> sets "${name}" more than once.`);
  const written = value === null ? '' : `${name}="${value}"`;

  let updated: string;
  if (matches[0]) {
    const { start, end } = offsets(matches[0], bom);
    if (value === null) {
      // Remove the attribute with the whitespace that separates it from the previous one.
      let from = start;
      while (from > 0 && /\s/u.test(source[from - 1])) from--;
      updated = source.slice(0, from) + source.slice(end);
    } else {
      updated = source.slice(0, start) + written + source.slice(end);
    }
  } else {
    if (value === null) return source;
    const last = attributes.at(-1);
    if (!last) throw new LiteralAttributeError(`<${before.name}> has no attributes to follow.`);
    const { end } = offsets(last, bom);
    updated = `${source.slice(0, end)} ${written}${source.slice(end)}`;
  }

  // The edit must read back as exactly the intended change.
  let after: ElementAttributes;
  try {
    after = readElementAttributes(updated, objectId);
  } catch {
    throw new LiteralAttributeError(`Could not write "${name}" as a literal attribute.`);
  }
  const expected = { ...before.literal };
  if (value === null) delete expected[name];
  else expected[name] = value;
  if (JSON.stringify(sorted(after.literal)) !== JSON.stringify(sorted(expected)) ||
      after.expressions.join() !== before.expressions.join() || after.name !== before.name) {
    throw new LiteralAttributeError(`Could not write "${name}" as a literal attribute.`);
  }
  return updated;
}

function sorted(record: Record<string, LiteralValue>): [string, LiteralValue][] {
  return Object.entries(record).sort(([left], [right]) => left.localeCompare(right));
}
