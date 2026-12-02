import { describe, expect, it } from 'vitest';
import { renderSlide } from '../packages/renderer/index';
import { anchorMarkdownObjects } from '../packages/core/markdown-text';
import { rendererConfig } from '../mekurist.config';

describe('shared slide renderer', () => {
  it('keeps Markdown blocks in flow by default and gives them placement handles', async () => {
    const html = await renderSlide({ width: 1024, height: 768 }, {
      id: 'markdown',
      format: 'md',
      source: '# Markdown\n\nThe expression `{2 + 2}` is literal.\n\n| Key | Value |\n| --- | --- |\n| a | b |',
    });
    expect(html).toContain('width:1024px;height:768px');
    expect(html).toMatch(/<h1[^>]+data-text-target="markdown:0"[^>]+data-markdown-placement="flow">Markdown<\/h1>/);
    expect(html).toMatch(/<table[^>]+data-object-id="md-block-[a-f0-9]+"/);
    expect(html).toContain('<th data-text-target="markdown:2" data-text-kind="tableCell">Key</th>');
    expect(html).not.toContain('view-transition-name');
  });

  it('marks a top-level list as one text target and keeps nested lists inside it', async () => {
    const html = await renderSlide({ width: 1280, height: 720 }, {
      id: 'lists',
      format: 'md',
      source: '- one\n  1. nested\n- two\n\nAfter\n\n> - quoted\n>\n>   more\n',
    });
    expect(html).toMatch(/<ul data-text-target="markdown:0" data-text-kind="list" data-object-id="md-block-[a-f0-9]+"[^>]*>\s*<li>one\s*<ol>\s*<li>nested<\/li>/);
    expect(html).toContain('<p data-text-target="markdown:1" data-text-kind="paragraph"');
    expect(html).toContain('<p data-text-target="markdown:3" data-text-kind="paragraph">more</p>');
  });

  it('renders the local plugin, evaluated MDX and a base-aware image on a 16:9 canvas', async () => {
    const html = await renderSlide({ width: 1280, height: 720 }, {
      id: 'mdx',
      title: 'Toolkit',
      format: 'mdx',
      source: '<Callout id="note">The answer is {6 * 7}.</Callout>\n\n<Image id="paper" src="../assets/images/deck.webp" alt="Paper" />',
      layout: { version: 1, objects: { paper: { position: { x: 17, y: 26 }, size: { width: 27, height: 38 } } } },
    }, '/deck/', rendererConfig);
    expect(html).toContain('width:1280px;height:720px');
    expect(html).toContain('The answer is 42.');
    expect(html).toContain('data-object-id="note"');
    expect(html).toContain('data-editable-text="true"');
    expect(html).toContain('src="/deck/assets/images/deck.webp"');
    expect(html).toContain('left:17px;top:26px;width:27px;height:38px');
  });

  it('keeps a saved placement attached to its Markdown block after reordering', async () => {
    const project = { width: 1280, height: 720 };
    const slide = { id: 'markdown', format: 'md' as const, source: '# Heading\r\n\r\nOther text\r\n' };
    const original = await renderSlide(project, slide);
    const [, id] = /<h1[^>]*data-object-id="(md-block-[a-f0-9]+)"/.exec(original)!;
    const anchored = anchorMarkdownObjects(slide.source, slide.id, new Set([id]));
    expect(anchored).toBe(`<!-- mekurist:object ${id} -->\r\n\r\n${slide.source}`);
    expect(anchorMarkdownObjects(anchored, slide.id, new Set([id]))).toBe(anchored);

    const moved = await renderSlide(project, {
      ...slide,
      source: `Other text\r\n\r\n<!-- mekurist:object ${id} -->\r\n\r\n# Changed heading\r\n`,
      layout: { objects: { [id]: { position: { x: 35, y: -10 } } } },
    });
    expect(moved).toContain(`data-object-id="${id}" data-markdown-placement="anchored" style="position:relative;left:35px;top:-10px;`);
    expect(moved).not.toContain('<!-- mekurist:object');
  });

  it('rejects repeated persistent object IDs', async () => {
    await expect(renderSlide({ width: 1280, height: 720 }, {
      id: 'duplicates',
      source: '<Text id="a">First</Text>\n\n<Text id="a">Second</Text>',
    })).rejects.toThrow(/duplicate.*a/i);
  });

  it.each(['md', 'mdx'] as const)('renders inline and display LaTeX from %s slides with MathML', async (format) => {
    const source = String.raw`Energy $E = mc^2$.

$$
\frac{1}{2}
$$

\$25`;
    const html = await renderSlide({ width: 1280, height: 720 }, { id: 'math', format, source });
    expect(html.match(/<math[ >]/g)).toHaveLength(2);
    expect(html).toContain('class="katex-display"');
    expect(html).toContain('<mfrac>');
    expect(html).toContain('$25');
  });

  it('supports positioning a standard MDX Math component', async () => {
    const html = await renderSlide({ width: 1280, height: 720 }, {
      id: 'math-object',
      source: String.raw`<Math id="ratio" tex="\frac{1}{2}" />`,
      layout: { objects: { ratio: { position: { x: 30, y: 40 } } } },
    });
    expect(html).toContain('data-object-id="ratio"');
    expect(html).toContain('left:30px;top:40px');
    expect(html).toContain('<mfrac>');
  });
});
