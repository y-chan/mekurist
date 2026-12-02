import { describe, expect, it } from 'vitest';
import { appendMarkdownList, convertMarkdownBlock } from './markdown-list.js';
import { markdownBlockIds, readMarkdownText, replaceMarkdownText } from './markdown-text.js';

const ids = (source: string, format: 'md' | 'mdx' = 'md') => markdownBlockIds(source, 'deck', format);
const convert = (source: string, block: number, to: 'bulleted' | 'numbered' | 'paragraphs', format: 'md' | 'mdx' = 'md') =>
  convertMarkdownBlock(source, 'deck', ids(source, format)[block], to, format);

describe('adding a list', () => {
  it('appends a bulleted list block and returns its object ID', () => {
    const source = '# Title\n\nIntro\n';
    const result = appendMarkdownList(source, 'deck', 'md');
    expect(result.source).toBe('# Title\n\nIntro\n\n- Item\n');
    expect(result.objectId).toBe(ids(result.source)[2]);
  });

  it('keeps CRLF line endings, the BOM and the bullet style of the slide', () => {
    const source = '﻿# Title\r\n\r\n* one\r\n\r\nText\r\n';
    expect(appendMarkdownList(source, 'deck', 'md').source).toBe('﻿# Title\r\n\r\n* one\r\n\r\nText\r\n\r\n* Item\r\n');
  });

  it('uses another bullet when the same one would extend the list before it', () => {
    expect(appendMarkdownList('# Title\n\n- one\n', 'deck', 'md').source).toBe('# Title\n\n- one\n\n* Item\n');
  });

  it('works after MDX components and refuses a slide that ends in an open code fence', () => {
    const source = '# Title\n\n<Text id="note">Hi</Text>\n';
    expect(appendMarkdownList(source, 'deck', 'mdx').source).toBe(`${source}\n- Item\n`);
    expect(() => appendMarkdownList('# Title\n\n```\ncode\n', 'deck', 'md')).toThrow(/cannot be added/);
  });
});

describe('editing a list as Markdown lines', () => {
  const source = 'Intro\n\n  - one\n    - nested\n  - two\n\nAfter\n';

  it('reads the whole top-level list with its indentation as one target', () => {
    expect(readMarkdownText(source, 'markdown:1')).toEqual({ text: '  - one\n    - nested\n  - two' });
    expect(readMarkdownText(source, 'markdown:2')).toEqual({ text: 'After' });
  });

  it('writes the list back and leaves the other blocks alone', () => {
    const updated = replaceMarkdownText(source, 'markdown:1', '  - one\n    - nested\n    - more\n  - **two**\n');
    expect(updated).toBe('Intro\n\n  - one\n    - nested\n    - more\n  - **two**\n\nAfter\n');
  });

  it('keeps CRLF line endings and the BOM in MDX', () => {
    const mdx = '﻿# Title\r\n\r\n{/* note */}\r\n\r\n1. one\r\n2. two\r\n';
    expect(readMarkdownText(mdx, 'markdown:1', 'mdx')).toEqual({ text: '1. one\r\n2. two' });
    expect(replaceMarkdownText(mdx, 'markdown:1', '1. one\n   - a\n2. two', 'mdx'))
      .toBe('﻿# Title\r\n\r\n{/* note */}\r\n\r\n1. one\r\n   - a\r\n2. two\r\n');
  });

  it('refuses text that would no longer be one list', () => {
    expect(() => replaceMarkdownText(source, 'markdown:1', 'just text')).toThrow(/one list/);
    expect(() => replaceMarkdownText(source, 'markdown:1', '- one\n* two')).toThrow(/one list/);
    expect(() => replaceMarkdownText(source, 'markdown:1', '- one\n\n---')).toThrow(/one list/);
    expect(() => replaceMarkdownText(source, 'markdown:1', ' \n ')).toThrow(/at least one list item/);
  });

  it('keeps lists inside blockquotes edited per paragraph', () => {
    const quoted = '> - one\n> - two\n';
    expect(readMarkdownText(quoted, 'markdown:0')).toEqual({ text: 'one' });
  });
});

describe('changing between paragraphs and lists', () => {
  it('turns a paragraph into a bulleted or numbered item and indents its continuation lines', () => {
    const source = '# Title\n\nFirst line\nsecond line\n\nAfter\n';
    expect(convert(source, 1, 'bulleted').source).toBe('# Title\n\n- First line\n  second line\n\nAfter\n');
    expect(convert(source, 1, 'numbered').source).toBe('# Title\n\n1. First line\n   second line\n\nAfter\n');
    expect(convert(source, 1, 'paragraphs').source).toBe(source);
    expect(convert(source, 1, 'bulleted').objectId).toBe(ids(source)[1]);
  });

  it('follows the marker style of the slide and avoids joining a neighbouring list', () => {
    expect(convert('1) one\n\nText\n', 1, 'numbered').source).toBe('1) one\n\n1. Text\n');
    expect(convert('* one\n\nText\n', 1, 'bulleted').source).toBe('* one\n\n- Text\n');
    expect(convert('+ one\n\n1. two\n\nText\n', 2, 'bulleted').source).toBe('+ one\n\n1. two\n\n+ Text\n');
  });

  it('switches a list between bulleted and numbered and keeps nested lines under the text', () => {
    const source = 'Intro\n\n- one\n  - nested\n- two\n  continued\n';
    const numbered = convert(source, 1, 'numbered').source;
    expect(numbered).toBe('Intro\n\n1. one\n   - nested\n2. two\n   continued\n');
    expect(convert(numbered, 1, 'bulleted').source).toBe(source);
    expect(convert('* a\n* b\n', 0, 'numbered').source).toBe('1. a\n2. b\n');
    // `1)` would join the list above, so the other delimiter is used.
    expect(convert('1) a\n2) b\n\n- c\n', 1, 'numbered').source).toBe('1) a\n2) b\n\n1. c\n');
    expect(convert('1) a\n\nText\n\n- c\n', 2, 'numbered').source).toBe('1) a\n\nText\n\n1) c\n');
  });

  it('numbers from 1 and keeps CRLF and the BOM', () => {
    const source = '﻿- a\r\n- b\r\n- c\r\n';
    expect(convert(source, 0, 'numbered').source).toBe('﻿1. a\r\n2. b\r\n3. c\r\n');
    expect(convert('5. a\n6. b\n', 0, 'bulleted').source).toBe('- a\n- b\n');
  });

  it('turns a list into paragraphs and renames the unanchored blocks after it', () => {
    const source = '- one\n- two\n  more\n\nAfter\n';
    const before = ids(source);
    const result = convert(source, 0, 'paragraphs');
    expect(result.source).toBe('one\n\ntwo\nmore\n\nAfter\n');
    const after = ids(result.source);
    expect(result.objectId).toBe(before[0]);
    expect(result.renamed).toEqual({ [before[1]]: after[2] });
  });

  it('converts in MDX and keeps comments and expressions', () => {
    const source = '# Title\n\n{/* keep */}\n\n- one {1 + 1}\n- two\n\n<Text id="x">Hi</Text>\n';
    expect(convert(source, 1, 'numbered', 'mdx').source)
      .toBe('# Title\n\n{/* keep */}\n\n1. one {1 + 1}\n2. two\n\n<Text id="x">Hi</Text>\n');
    expect(convert(source, 1, 'paragraphs', 'mdx').source)
      .toBe('# Title\n\n{/* keep */}\n\none {1 + 1}\n\ntwo\n\n<Text id="x">Hi</Text>\n');
  });

  it('refuses conversions that would change other content', () => {
    expect(() => convert('- a\n  - nested\n', 0, 'paragraphs')).toThrow(/plain text/);
    expect(() => convert('- [ ] task\n', 0, 'paragraphs')).toThrow(/Task list/);
    expect(() => convert('- a\n---\n', 0, 'paragraphs')).toThrow(/without changing other content/);
    expect(() => convert('# Title\n', 0, 'bulleted')).toThrow(/paragraph or list/);
    expect(() => convertMarkdownBlock('Text\n', 'deck', 'md-block-000000000000000000000000', 'bulleted', 'md')).toThrow(/not found/);
  });
});
