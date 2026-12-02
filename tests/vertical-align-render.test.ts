import { describe, expect, it } from 'vitest';
import { renderSlide } from '../packages/renderer/index';

const project = { width: 1280, height: 720 };
const source = '<Text id="summary">Slides from <strong>Markdown</strong>,<br />components and <em>room</em>.</Text>';
const geometry = { position: { x: 73, y: 445 }, size: { width: 488, height: 100 }, style: { fontSize: 30, textAlign: 'center' } };

function objectTag(html: string) {
  return /<div [^>]*data-object-id="summary"[^>]*>/.exec(html)?.[0] ?? '';
}

function render(verticalAlign?: 'top' | 'middle' | 'bottom', style?: Record<string, string | number>) {
  return renderSlide(project, {
    id: 'aligned',
    source,
    layout: { objects: { summary: { ...geometry, ...(style ? { style } : {}), ...(verticalAlign ? { verticalAlign } : {}) } } },
  });
}

describe('vertically aligned text', () => {
  it('renders text without the setting exactly as before', async () => {
    const html = await render();
    expect(objectTag(html)).toBe(
      '<div data-editable-text="true" data-object-id="summary" ' +
      'style="font-size:30px;text-align:center;position:absolute;left:73px;top:445px;width:488px;height:100px;' +
      'view-transition-name:mkobj-73-75-6d-6d-61-72-79" data-mekurist-component="Text">',
    );
    expect(html).not.toContain('align-content');
    expect(await render('top')).toBe(html);
  });

  it('aligns the content with align-content on the object element and keeps its inline children', async () => {
    const plain = await render();
    for (const [align, value] of [['middle', 'center'], ['bottom', 'end']] as const) {
      const html = await render(align);
      const tag = objectTag(html);
      const style = /style="([^"]*)"/.exec(tag)![1];
      expect(style).toContain(`align-content:${value}`);
      expect(style).toContain('text-align:center');
      // The element with the object ID still carries the geometry and the Magic Move name.
      expect(style).toContain('position:absolute;left:73px;top:445px;width:488px;height:100px');
      expect(style).toMatch(/view-transition-name:mkobj-[\da-f-]+$/);
      // Only the style changes: the children stay inline, with no wrapper element.
      expect(html.replace(tag, '')).toBe(plain.replace(objectTag(plain), ''));
      expect(html).toContain(`${tag}Slides from <strong>Markdown</strong>,<br/>components and <em>room</em>.</div>`);
    }
  });

  it('lets the field win over an alignContent style', async () => {
    const style = /style="([^"]*)"/.exec(objectTag(await render('bottom', { alignContent: 'center' })))![1];
    expect(style).toContain('align-content:end');
    expect(style).not.toContain('align-content:center');
  });

  it('applies to placed Markdown blocks too', async () => {
    const html = await renderSlide(project, {
      id: 'markdown',
      format: 'md',
      source: '<!-- mekurist:object md-block-0123456789abcdef01234567 -->\nA paragraph.\n',
      layout: { objects: { 'md-block-0123456789abcdef01234567': { size: { width: 400, height: 200 }, verticalAlign: 'middle' } } },
    });
    expect(/<p [^>]*data-object-id="md-block-0123456789abcdef01234567"[^>]*>/.exec(html)?.[0]).toContain('align-content:center');
  });
});
