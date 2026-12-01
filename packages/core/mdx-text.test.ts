import { describe, expect, it } from 'vitest';
import { renderSlide } from '../renderer/index.js';
import { readMdxText, readMdxTextContent, replaceMdxText } from './mdx-text.js';

describe('localized MDX text editing', () => {
  it('preserves everything outside the body, including a BOM, CRLF, frontmatter, and authored code', () => {
    const source = [
      '\uFEFF---',
      'title: "日本語 { 🎞"',
      '---',
      '',
      'import helper from "./unresolved.js"',
      '',
      '{/* 外側のコメント */}',
      '',
      '<Text',
      "  id='caption'",
      '  aria-label="Angle > character"',
      '  className={helper.title}',
      '>Fish &amp; chips</Text>',
      '',
      '<Text id="neighbor">{helper.description}</Text>',
      '',
    ].join('\r\n');

    expect(readMdxText(source, 'caption')).toBe('Fish & chips');
    expect(replaceMdxText(source, 'caption', 'Fish & chips')).toBe(source);
    expect(replaceMdxText(source, 'caption', '変更後 🎞。')).toBe(source.replace('Fish &amp; chips', '変更後 🎞。'));
  });

  it('writes markup characters and braces as literal text and supports later edits', async () => {
    const source = '<Text id="caption" as="h2">Before</Text>\n\n{/* keep */}\n';
    const text = '比較 <script> & {value} **太字** [link] 😀';
    const next = replaceMdxText(source, 'caption', text);
    expect(readMdxText(next, 'caption')).toBe(text);
    expect(replaceMdxText(next, 'caption', 'After')).toBe(source.replace('Before', 'After'));

    const html = await renderSlide({ width: 400, height: 300 }, { id: 'literal', source: next });
    expect(html).toContain('比較 &lt;script&gt; &amp; {value} **太字** [link] 😀');
    expect(html).not.toContain('<script>');
  });

  it('stores URL-like text as a literal string so GFM does not linkify it', async () => {
    const source = '<Text id="caption">Before</Text>';
    const text = 'https://example.com and a@example.com';
    const next = replaceMdxText(source, 'caption', text);
    expect(readMdxText(next, 'caption')).toBe(text);
    const html = await renderSlide({ width: 400, height: 300 }, { id: 'literal', source: next });
    expect(html).toContain(text);
    expect(html).not.toContain('<a ');
  });

  it('can clear and repopulate a paired Text body', () => {
    const source = '<Text id="caption">Before</Text>';
    const empty = replaceMdxText(source, 'caption', '');
    expect(empty).toBe('<Text id="caption"></Text>');
    expect(readMdxText(empty, 'caption')).toBe('');
    expect(replaceMdxText(empty, 'caption', 'Restored')).toBe('<Text id="caption">Restored</Text>');
  });

  it.each([
    '<Text id="different">Missing</Text>',
    '<Text id="caption" />',
    '<Text id={"caption"}>Computed ID</Text>',
    '<Text id="caption" {...props}>Spread</Text>',
    '<Text id="caption" as={tag}>Computed tag</Text>',
    '<Text id="caption" as="style">Raw CSS</Text>',
    '<Text id="caption" dangerouslySetInnerHTML={raw}></Text>',
    '<Text id="caption" children={other}></Text>',
    '<Text id="caption">First</Text>\n\n<Image id="caption" src="/img" />',
    'import { Custom as Text } from "./custom.js"\n\n<Text id="caption">Shadowed</Text>',
    'export const { custom: Text } = controls\n\n<Text id="caption">Shadowed</Text>',
  ])('declines source-only or ambiguous content (%s)', (source) => {
    expect(() => readMdxText(source, 'caption')).toThrow();
    expect(() => replaceMdxText(source, 'caption', 'After')).toThrow();
  });

  it('round-trips line breaks and blank lines without rewriting neighboring content', async () => {
    const source = '<Text id="caption">Before<br />After</Text>\n\n{/* keep */}';
    const replacement = 'First\n\nhttps://example.com';
    expect(readMdxText(source, 'caption')).toBe('Before\nAfter');
    const next = replaceMdxText(source, 'caption', replacement);
    expect(next).toMatch(/<br\s*\/><br\s*\/>/);
    expect(next.endsWith('</Text>\n\n{/* keep */}')).toBe(true);
    expect(readMdxText(next, 'caption')).toBe(replacement);
    const html = await renderSlide({ width: 400, height: 300 }, { id: 'literal', source: next });
    expect(html).toContain('First<br/><br/>https://example.com');
  });

  it('declines invalid input', () => {
    const source = '<Text id="caption">Before</Text>';
    expect(() => replaceMdxText(source, 'caption', '\0')).toThrow('valid plain text');
  });

  it('reads and writes nested inline styles while keeping bytes outside Text intact', async () => {
    const source = '{/* keep */}\r\n<Text id="caption">**Strong *inner*** plain</Text>\r\n';
    const original = readMdxTextContent(source, 'caption');
    expect(original).toEqual({ text: 'Strong inner plain', runs: [
      { text: 'Strong ', marks: ['strong'] },
      { text: 'inner', marks: ['strong', 'em'] },
      { text: ' plain', marks: [] },
    ] });
    expect(replaceMdxText(source, 'caption', original.text, original.runs)).toBe(source);
    const runs = original.runs!.map((run, index) => index === 1 ? { ...run, text: 'inner\n続き' } : run);
    const text = runs.map((run) => run.text).join('');
    const next = replaceMdxText(source, 'caption', text, runs);
    expect(next).toBe('{/* keep */}\r\n<Text id="caption"><strong>Strong <em>inner<br />続き</em></strong> plain</Text>\r\n');
    expect(readMdxTextContent(next, 'caption').runs).toEqual(runs);
    const html = await renderSlide({ width: 400, height: 300 }, { id: 'rich', source: next });
    expect(html).toContain('<strong>Strong <em>inner<br/>続き</em></strong> plain');
  });

  it('lets text around expressions, comments, and styled elements change without rewriting them', () => {
    const expression = '{1  + 2}';
    const comment = '{/* keep   exactly */}';
    const styled = '<span style={{ color: "tomato" }}>inside</span>';
    const source = `<Text id="caption">Before ${expression}${comment}${styled} after</Text>\r\n`;
    const original = readMdxTextContent(source, 'caption');
    expect(original.runs?.filter((run) => run.protectedId !== undefined).map((run) => run.label)).toEqual(['Expression', 'Comment', 'span']);
    const runs = original.runs!.map((run) => run.protectedId === undefined ? { ...run, text: run.text.toUpperCase() } : run);
    const replacement = replaceMdxText(source, 'caption', 'BEFORE  AFTER', runs);
    expect(replacement).toBe(`<Text id="caption">BEFORE ${expression}${comment}${styled} AFTER</Text>\r\n`);
    expect(() => replaceMdxText(source, 'caption', 'BEFORE  AFTER', runs.slice(1))).toThrow();
    expect(() => replaceMdxText(source, 'caption', 'BEFORE  AFTER', runs.filter((run) => run.protectedId !== 1)))
      .toThrow('Keep protected MDX items in place');
  });

  it('edits text in an authored multiline paragraph', () => {
    const source = '<Text id="caption">\n  Multiple source lines\n</Text>';
    const original = readMdxTextContent(source, 'caption');
    expect(original.text).toBe('Multiple source lines');
    const next = replaceMdxText(source, 'caption', 'Changed', [{ text: 'Changed', marks: ['p'] }]);
    expect(readMdxTextContent(next, 'caption').text).toBe('Changed');
  });

  it('preserves inline LaTeX when editing adjacent MDX text', () => {
    const formula = String.raw`$\frac{1}{2}$`;
    const source = `<Text id="caption">Before ${formula} after</Text>`;
    const original = readMdxTextContent(source, 'caption');
    expect(original.runs?.find((run) => run.protectedId !== undefined)?.label).toBe('Math');
    const runs = original.runs!.map((run) => run.protectedId === undefined ? { ...run, text: run.text.toUpperCase() } : run);
    expect(replaceMdxText(source, 'caption', 'BEFORE  AFTER', runs))
      .toBe(`<Text id="caption">BEFORE ${formula} AFTER</Text>`);
  });
});
