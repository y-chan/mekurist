import { createProcessor } from '@mdx-js/mdx';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { appendTextRun, inlineMarks, type InlineMark, type InlineTextRun } from './text-format.js';

const parser = createProcessor({ format: 'mdx', remarkPlugins: [remarkFrontmatter, remarkGfm, remarkMath] });
const lineBreak = /[\r\n\u2028\u2029]/u;
const textElementNames = new Set(['div', 'span', 'p', 'blockquote', 'strong', 'em', 'small', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const markdownMarks: Partial<Record<string, InlineMark>> = { strong: 'strong', emphasis: 'em', delete: 'del', paragraph: 'p' };
const jsxMarks: Partial<Record<string, InlineMark>> = { b: 'strong', i: 'em', strikethrough: 'del' };

type Program = ReturnType<typeof parser.runSync>;
type Statement = Program['body'][number];
type Binding = Extract<Statement, { type: 'VariableDeclaration' }>['declarations'][number]['id'];

interface AstNode {
  type: string;
  name?: string;
  value?: string;
  attributes?: { type: string; name?: string; value?: unknown; position?: AstNode['position'] }[];
  children?: AstNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { estree?: Program | null };
}

interface TextRange {
  start: number;
  end: number;
  text: string;
  runs: InlineTextRun[];
  protectedSource: string[];
}

function bindsComponent(binding: Binding | null | undefined, name: string): boolean {
  switch (binding?.type) {
    case 'Identifier': return binding.name === name;
    case 'ObjectPattern':
      return binding.properties.some((property) => bindsComponent(property.type === 'RestElement' ? property.argument : property.value, name));
    case 'ArrayPattern': return binding.elements.some((element) => bindsComponent(element, name));
    case 'AssignmentPattern': return bindsComponent(binding.left, name);
    case 'RestElement': return bindsComponent(binding.argument, name);
    default: return false;
  }
}

function shadowsComponent(statement: Statement, name: string): boolean {
  switch (statement.type) {
    case 'ImportDeclaration': return statement.specifiers.some((specifier) => bindsComponent(specifier.local, name));
    case 'ExportNamedDeclaration':
    case 'ExportDefaultDeclaration': {
      const declaration = statement.declaration;
      if (declaration?.type === 'VariableDeclaration') return declaration.declarations.some(({ id }) => bindsComponent(id, name));
      if (declaration?.type === 'FunctionDeclaration' || declaration?.type === 'ClassDeclaration') return bindsComponent(declaration.id, name);
      return false;
    }
    default: return false;
  }
}

function findTextNode(root: AstNode, objectId: string, editablePluginComponents: readonly string[]): AstNode {
  const matches: AstNode[] = [];
  const statements: Statement[] = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'mdxjsEsm') {
      const program = node.data?.estree;
      if (program) statements.push(...program.body);
    }
    if (node.attributes?.some((attribute) => attribute.type === 'mdxJsxAttribute' &&
        (attribute.name === 'id' || attribute.name === 'data-object-id') && attribute.value === objectId)) {
      matches.push(node);
    }
    for (const child of node.children ?? []) stack.push(child);
  }

  const name = matches[0]?.name;
  if (matches.length !== 1 || !name || (name !== 'Text' && !editablePluginComponents.includes(name))) {
    throw new Error('Choose a text-editable component with a unique object ID.');
  }
  if (statements.some((statement) => shadowsComponent(statement, name))) {
    throw new Error('This component is shadowed by MDX module code.');
  }
  return matches[0];
}

function readTextRuns(node: AstNode, source: string, bomLength: number) {
  const runs: InlineTextRun[] = [];
  const protectedSource: string[] = [];
  for (const child of node.children ?? []) readTextPart(child, []);
  return { runs, protectedSource };

  function readTextPart(child: AstNode, marks: InlineMark[]) {

    if (child.type === 'text' && typeof child.value === 'string') {
      appendTextRun(runs, child.value, marks);
      return;
    }
    if (child.type === 'inlineCode' && typeof child.value === 'string') {
      appendTextRun(runs, child.value, [...marks, 'code']);
      return;
    }
    let mark = Object.hasOwn(markdownMarks, child.type) ? markdownMarks[child.type] : undefined;
    if ((child.type === 'mdxJsxTextElement' || child.type === 'mdxJsxFlowElement') && !child.attributes?.length) {
      const name = child.name;
      if (name === 'br' && !child.children?.length) {
        appendTextRun(runs, '\n', marks);
        return;
      }
      if (name && Object.hasOwn(jsxMarks, name)) mark = jsxMarks[name];
      else mark = inlineMarks.find((supported) => supported === name);
    }
    if (mark) {
      for (const nested of child.children ?? []) readTextPart(nested, [...marks, mark]);
      return;
    }
    if (child.type === 'mdxTextExpression' || child.type === 'mdxFlowExpression') {
      const statement = child.data?.estree?.body[0];
      if (statement?.type === 'ExpressionStatement' && statement.expression.type === 'Literal') {
        const value = statement.expression.value;
        if (typeof value === 'string' && child.value === JSON.stringify(value) && !lineBreak.test(value)) {
          appendTextRun(runs, value, marks);
          return;
        }
      }
    }
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      const value = source.slice(start + bomLength, end + bomLength);
      const label = child.name ?? (child.type.endsWith('Expression')
        ? (/^\{\s*\/\*/.test(value) ? 'Comment' : 'Expression')
        : child.type === 'link' ? 'Link' : child.type === 'inlineMath' || child.type === 'math' ? 'Math' : 'MDX');
      runs.push({ text: '', marks, protectedId: protectedSource.push(value) - 1, label });
      return;
    }
    // GFM can create a link without source offsets. Its literal text still belongs to this run.
    if (child.type === 'link' && child.children?.every((part) => part.type === 'text')) {
      const value = child.children.map((part) => part.value ?? '').join('');
      runs.push({ text: '', marks, protectedId: protectedSource.push(value) - 1, label: 'Link' });
      return;
    }
    throw new Error('Could not identify the source range of an inline MDX item.');
  }
}

function locateText(source: string, objectId: string, editablePluginComponents: readonly string[] = []): TextRange {
  const bomLength = Number(source.startsWith('\uFEFF'));
  const root = parser.parse(source.slice(bomLength)) as AstNode;
  const node = findTextNode(root, objectId, editablePluginComponents);
  const attributes = node.attributes ?? [];
  const idAttributes = attributes.filter((attribute) => attribute.name === 'id' || attribute.name === 'data-object-id');
  if (!objectId.trim() || idAttributes.length !== 1 || idAttributes[0].name !== 'id' || idAttributes[0].value !== objectId) {
    throw new Error('An explicit, unambiguous literal id is required on the component.');
  }
  if (attributes.some((attribute) => attribute.type !== 'mdxJsxAttribute' ||
      attribute.name === 'children' || attribute.name === 'dangerouslySetInnerHTML' ||
      (attribute.name === 'as' && (typeof attribute.value !== 'string' || !textElementNames.has(attribute.value))))) {
    throw new Error('This Text uses attributes that require editing in the MDX source.');
  }

  // The parser finds the element and attribute boundaries, even when a prop contains `>`.
  // These checks locate the paired tags inside that exact range, including an empty child.
  const attributeEnd = attributes.at(-1)?.position?.end.offset;
  const elementEnd = node.position?.end.offset;
  if (attributeEnd === undefined || elementEnd === undefined) throw new Error('The Text source range could not be found.');
  const from = attributeEnd + bomLength;
  const tagTail = source.slice(from, elementEnd + bomLength);
  const opening = /^[\t \r\n]*>/u.exec(tagTail);
  const closing = /<\/\s*([A-Za-z][\w.-]*)\s*>$/u.exec(tagTail);
  if (!opening || closing?.[1] !== node.name || !closing) throw new Error('Use paired opening and closing tags to edit this component.');
  const { runs, protectedSource } = readTextRuns(node, source, bomLength);
  return { start: from + opening[0].length, end: from + closing.index, text: runs.map((run) => run.text).join(''), runs, protectedSource };
}

/** Read the editable plain-text body of one standard Text element. */
export function readMdxText(source: string, objectId: string): string {
  return locateText(source, objectId).text;
}

/** Return formatting runs when the block contains supported inline marks. */
export function readMdxTextContent(source: string, objectId: string, editablePluginComponents: readonly string[] = []): { text: string; runs?: InlineTextRun[] } {
  const { text, runs } = locateText(source, objectId, editablePluginComponents);
  return runs.some((run) => run.marks.length || run.protectedId !== undefined) ? { text, runs } : { text };
}

function normalizeRuns(text: string, input: unknown, original: InlineTextRun[]): InlineTextRun[] {
  if (!Array.isArray(input)) throw new Error('Invalid inline text formatting.');
  const runs: InlineTextRun[] = [];
  const protectedRuns = original.filter((run) => run.protectedId !== undefined);
  let nextProtected = 0;
  for (const run of input) {
    if (!run || typeof run.text !== 'string' || !Array.isArray(run.marks) || run.marks.length > 32 ||
        run.marks.some((mark: InlineMark) => !inlineMarks.includes(mark))) throw new Error('Invalid inline text formatting.');
    if (run.protectedId !== undefined) {
      const expected = protectedRuns[nextProtected++];
      if (!expected || run.protectedId !== expected.protectedId || run.text !== '' || run.marks.join() !== expected.marks.join()) {
        throw new Error('Keep protected MDX items in place and edit the surrounding text.');
      }
      runs.push(expected);
    } else {
      appendTextRun(runs, run.text.replace(/\r\n?/gu, '\n'), run.marks);
    }
  }
  if (nextProtected !== protectedRuns.length) throw new Error('Keep protected MDX items in place and edit the surrounding text.');
  if (runs.map((run) => run.text).join('') !== text) throw new Error('Inline formatting does not match the text.');
  return runs;
}

function serializeRichRuns(runs: InlineTextRun[], protectedSource: string[], encode: (line: string) => string): string {
  let body = '';
  let previous: InlineMark[] = [];
  for (const { text, marks, protectedId } of runs) {
    let shared = 0;
    while (shared < previous.length && shared < marks.length && previous[shared] === marks[shared]) shared++;
    body += previous.slice(shared).reverse().map((mark) => `</${mark}>`).join('');
    body += marks.slice(shared).map((mark) => `<${mark}>`).join('');
    body += protectedId === undefined ? text.split('\n').map(encode).join('<br />') : protectedSource[protectedId];
    previous = marks;
  }
  return body + previous.slice().reverse().map((mark) => `</${mark}>`).join('');
}

function sameRuns(left: InlineTextRun[], right: InlineTextRun[]) {
  return left.length === right.length && left.every((run, i) =>
    run.text === right[i].text && run.protectedId === right[i].protectedId && run.marks.join() === right[i].marks.join());
}

/** Change only the content bytes between a matched Text element's tags. */
export function replaceMdxText(source: string, objectId: string, text: string, formatting?: unknown, editablePluginComponents: readonly string[] = []): string {
  if (/[\0\u2028\u2029]/u.test(text) || !text.isWellFormed()) throw new Error('Enter valid plain text.');
  text = text.replace(/\r\n?/gu, '\n');
  const range = locateText(source, objectId, editablePluginComponents);
  if (formatting === undefined && text === range.text) return source;
  if (formatting === undefined && range.runs.some((run) => run.marks.length || run.protectedId !== undefined)) {
    throw new Error('Formatting runs are required to edit styled text.');
  }
  const runs = formatting === undefined
    ? (text ? [{ text, marks: [] }] : [])
    : normalizeRuns(text, formatting, range.runs);
  if (sameRuns(range.runs, runs)) return source;

  const splice = (body: string) => source.slice(0, range.start) + body + source.slice(range.end);
  const escape = (line: string) => line.replace(/[&<>{}\\*_\x5B\x5D`~$]/gu, (character) => `&#${character.charCodeAt(0)};`);
  const matches = (updated: string) => {
    const actual = locateText(updated, objectId, editablePluginComponents);
    return sameRuns(actual.runs, runs) && actual.protectedSource.length === range.protectedSource.length &&
      actual.protectedSource.every((value, index) => value === range.protectedSource[index]);
  };
  const candidate = splice(serializeRichRuns(runs, range.protectedSource, escape));
  try {
    if (matches(candidate)) return candidate;
  } catch {
    // GFM can reinterpret escaped text, for example when it resembles an autolink.
  }
  const literal = splice(serializeRichRuns(runs, range.protectedSource, (line) => line ? `{${JSON.stringify(line)}}` : ''));
  if (!matches(literal)) throw new Error('The replacement could not be represented as text.');
  return literal;
}
