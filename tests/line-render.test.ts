import { describe, expect, it } from 'vitest';
import { renderSlide } from '../packages/renderer/index';
import { lineBoxHeight, lineHeadSize, parseLineWidth } from '../packages/sdk/line';

const project = { width: 1280, height: 720 };

/** The opening tag of the element with this object ID. */
function objectTag(html: string, id: string): string {
  const match = new RegExp(`<div [^>]*data-object-id="${id}"[^>]*>`).exec(html);
  if (!match) throw new Error(`No object ${id} in ${html}`);
  return match[0];
}

/** The markup inside the object with this ID. */
function objectBody(html: string, id: string): string {
  const start = html.indexOf(objectTag(html, id)) + objectTag(html, id).length;
  return html.slice(start, html.indexOf('</div>', start));
}

describe('Line and Arrow components', () => {
  it('draws a line without arrowheads and an arrow with one at the end by default', async () => {
    const html = await renderSlide(project, { id: 'lines', source: '<Line id="line" />\n\n<Arrow id="arrow" />' });
    expect(objectTag(html, 'line')).toContain('data-mekurist-component="Line" data-line-head="none"');
    expect(objectTag(html, 'arrow')).toContain('data-mekurist-component="Arrow" data-line-head="end"');
    expect(objectBody(html, 'line')).toContain('data-line-part="shaft"');
    expect(objectBody(html, 'line')).not.toContain('data-line-part="head');
    expect(objectBody(html, 'arrow')).toContain('data-line-part="head-end"');
    expect(objectBody(html, 'arrow')).not.toContain('data-line-part="head-start"');
    expect(html).not.toContain('<canvas');
  });

  it.each([
    ['none', [], ['start', 'end']],
    ['start', ['start'], ['end']],
    ['end', ['end'], ['start']],
    ['both', ['start', 'end'], []],
  ] as const)('draws head="%s" arrowheads', async (head, present, absent) => {
    const html = await renderSlide(project, { id: 'heads', source: `<Arrow id="arrow" head="${head}" />` });
    const body = objectBody(html, 'arrow');
    for (const end of present) expect(body).toContain(`data-line-part="head-${end}"`);
    for (const end of absent) expect(body).not.toContain(`data-line-part="head-${end}"`);
    // The shaft stops inside each arrowhead so its square end does not show past the tip.
    expect(body).toContain(`left:${present.includes('start' as never) ? 'calc(var(--line-head-size) / 2)' : '0'};`);
    expect(body).toContain(`right:${present.includes('end' as never) ? 'calc(var(--line-head-size) / 2)' : '0'};`);
  });

  it('falls back to the default arrowheads for an unknown head value', async () => {
    const html = await renderSlide(project, { id: 'heads', source: '<Line id="line" head="sideways" />' });
    expect(objectTag(html, 'line')).toContain('data-line-head="none"');
  });

  it('applies layout geometry, stroke color, width and dash style', async () => {
    const html = await renderSlide(project, {
      id: 'styled',
      source: '<Arrow id="arrow" head="both" />',
      layout: {
        version: 1,
        objects: {
          arrow: {
            position: { x: 100, y: 200 },
            size: { width: 400, height: 32 },
            rotation: 30,
            style: { color: '#e11d48', '--line-width': 6, '--line-style': 'dashed' },
          },
        },
      },
    });
    const tag = objectTag(html, 'arrow');
    expect(tag).toContain('position:absolute;width:400px;height:32px;color:#e11d48;--line-width:6px;--line-style:dashed;left:100px;top:200px;transform:rotate(30deg)');
    expect(tag).toContain('view-transition-name:mkobj-61-72-72-6f-77');
    expect(tag).toContain('--line-head-size:calc(var(--line-width, 4px) * 3 + 8px)');
    const body = objectBody(html, 'arrow');
    expect(body).toContain('border-top:var(--line-width, 4px) var(--line-style, solid) currentColor');
    expect(body).toContain('top:calc(50% - var(--line-width, 4px) / 2)');
    expect(body.match(/fill="currentColor"/g)).toHaveLength(2);
    expect(body).toContain('transform:translateY(-50%) scaleX(-1)');
  });

  it('keeps a stroke width written as a CSS length', async () => {
    const html = await renderSlide(project, {
      id: 'length',
      source: '<Line id="line" />',
      layout: { version: 1, objects: { line: { style: { '--line-width': '2.5px', '--line-style': 'dotted' } } } },
    });
    expect(objectTag(html, 'line')).toContain('--line-width:2.5px;--line-style:dotted');
  });

  it('hides decorative lines from assistive technology unless they are labelled', async () => {
    const html = await renderSlide(project, { id: 'label', source: '<Line id="plain" />\n\n<Arrow id="labelled" aria-label="Next step" />' });
    expect(objectTag(html, 'plain')).toContain('aria-hidden="true"');
    expect(objectTag(html, 'labelled')).toContain('role="img"');
    expect(objectTag(html, 'labelled')).not.toContain('aria-hidden');
  });

  it('derives the arrowhead size and box height from the stroke width', () => {
    expect(lineHeadSize(4)).toBe(20);
    expect(lineBoxHeight(1)).toBe(24);
    expect(lineBoxHeight(4)).toBe(24);
    expect(lineBoxHeight(10)).toBe(42);
    expect(parseLineWidth(3)).toBe(3);
    expect(parseLineWidth('2.5px')).toBe(2.5);
    expect(parseLineWidth('thick')).toBeUndefined();
  });
});
