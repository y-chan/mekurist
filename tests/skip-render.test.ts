import { describe, expect, it } from 'vitest';
import { renderSlide, type RenderProject, type RenderSlide } from '../packages/renderer/index';

function deck(slides: Partial<RenderSlide>[], master: RenderProject['master']): RenderProject {
  return {
    title: 'Deck',
    width: 1280,
    height: 720,
    slides: slides.map((slide, index) => ({ id: `s${index + 1}`, title: `Slide ${index + 1}`, source: '# Hi', ...slide })),
    master,
  };
}

const render = (project: RenderProject, index: number) => renderSlide(project, project.slides![index]);
const pageNumber = async (project: RenderProject, index: number) =>
  /<span class="slide-master-page">([^<]*)<\/span>/.exec(await render(project, index))?.[1];

describe('page numbers with skipped slides', () => {
  it('counts presented slides only in {page} and {total}', async () => {
    const project = deck([{}, { skip: true }, {}, { skip: true }, {}], { pageNumber: '{page} / {total}' });
    expect(await pageNumber(project, 0)).toBe('1 / 3');
    expect(await pageNumber(project, 2)).toBe('2 / 3');
    expect(await pageNumber(project, 4)).toBe('3 / 3');
  });

  it('draws a skipped slide without a page number but keeps header and footer', async () => {
    const project = deck([{}, { skip: true }, {}], { header: 'Header {total}', footer: 'Footer', pageNumber: '{page} / {total}' });
    const html = await render(project, 1);
    expect(html).not.toContain('slide-master-page');
    expect(html).toContain('<header class="slide-master-header">Header 2</header>');
    expect(html).toContain('<span class="slide-master-footer-text">Footer</span>');
    // Showing the page number explicitly does not give a skipped slide a page.
    const shown = deck([{ skip: true, show: ['pageNumber'] }], { pageNumber: '{page}' });
    expect(await render(shown, 0)).not.toContain('slide-master');
  });

  it('inherits a section set on a skipped slide', async () => {
    const project = deck([{ section: 'Opening' }, { section: 'Hidden part', skip: true }, {}], { header: '{section}' });
    const header = async (index: number) => /<header class="slide-master-header">([^<]*)<\/header>/.exec(await render(project, index))?.[1];
    expect(await header(1)).toBe('Hidden part');
    expect(await header(2)).toBe('Hidden part');
  });

  it('keeps the numbering of a deck without skipped slides', async () => {
    const project = deck([{}, { skip: false }, {}], { pageNumber: '{page}/{total}' });
    expect(await pageNumber(project, 1)).toBe('2/3');
  });
});
