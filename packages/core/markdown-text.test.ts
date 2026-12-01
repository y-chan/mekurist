import { describe, expect, it } from 'vitest';
import { readMarkdownText, replaceMarkdownText } from './markdown-text.js';
import { readMdxTextContent, replaceMdxText } from './mdx-text.js';

describe('localized Markdown text editing', () => {
  const source = '\uFEFF---\r\ntitle: Deck\r\n---\r\n\r\n# Original ###\r\n\r\n**Body**\r\n\r\n| File | Use |\r\n| :--- | ---: |\r\n| \x60demo.md\x60 |  |\r\n';
  it('changes a heading or paragraph while preserving markers and unrelated bytes', () => {
    expect(readMarkdownText(source, 'markdown:0')).toEqual({ text: 'Original' });
    expect(replaceMarkdownText(source, 'markdown:0', 'New title')).toBe(source.replace('Original', 'New title'));
    expect(replaceMarkdownText(source, 'markdown:1', '**New** body')).toBe(source.replace('**Body**', '**New** body'));
    expect(() => replaceMarkdownText(source, 'markdown:1', 'New\n\n# Another')).toThrow(/single Markdown block/);
  });

  it('edits a cell without changing alignment, escaping pipes and keeping empty cells usable', () => {
    expect(readMarkdownText(source, 'markdown:4')).toEqual({ text: '\x60demo.md\x60' });
    expect(readMarkdownText(source, 'markdown:5')).toEqual({ text: '' });
    const update = replaceMarkdownText(source, 'markdown:4', 'A | B');
    expect(update).toBe(source.replace('\x60demo.md\x60', 'A \\| B'));
    expect(readMarkdownText(update, 'markdown:4')).toEqual({ text: 'A \\| B' });
    expect(replaceMarkdownText(source, 'markdown:5', 'Notes')).toContain('| \x60demo.md\x60 |  Notes|');
    expect(() => replaceMarkdownText(source, 'markdown:4', 'a\nb')).toThrow(/single line/);
  });

  it('reads and edits an opted-in plugin component without modifying its props', () => {
    const callout = '<Callout id="note" accent="#127861">Before</Callout>';
    expect(() => readMdxTextContent(callout, 'note')).toThrow();
    expect(readMdxTextContent(callout, 'note', ['Callout'])).toEqual({ text: 'Before' });
    expect(replaceMdxText(callout, 'note', 'After', undefined, ['Callout'])).toBe(callout.replace('Before', 'After'));
    expect(() => readMdxTextContent('import Callout from "./shadow.js"\n\n' + callout, 'note', ['Callout']))
      .toThrow(/shadowed/);
  });
});
