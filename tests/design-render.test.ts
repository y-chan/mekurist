import { describe, expect, it } from 'vitest';
import { renderSlide, type RenderProject, type RenderSlide } from '../packages/renderer/index';
import {
  fillMasterTemplate,
  resolveTheme,
  slideLayouts,
  themePresets,
} from '../packages/renderer/design';

const canvasStyle = (html: string) => {
  const match = /<div class="slide-canvas"[^>]* style="([^"]*)"/.exec(html);
  expect(match).not.toBeNull();
  return match![1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
};

const variable = (html: string, name: string) => {
  const match = new RegExp(`(?:^|;)${name}:([^;]*)`).exec(canvasStyle(html));
  return match?.[1];
};

const master = {
  author: 'Ada Lovelace',
  affiliation: 'Analytical Engines Ltd.',
  date: '2026-12-03',
  header: '{title} — {section}',
  footer: '{author} · {affiliation}',
  pageNumber: '{page} / {total}',
  logo: 'assets/images/logo.svg',
};

function deck(slides: Partial<RenderSlide>[], extra: Partial<RenderProject> = {}): RenderProject {
  return {
    title: 'The open web',
    width: 1280,
    height: 720,
    slides: slides.map((slide, index) => ({ id: `s${index + 1}`, title: `Slide ${index + 1}`, source: '# Hi', ...slide })),
    ...extra,
  };
}

const render = (project: RenderProject, index: number, base = '/') => renderSlide(project, project.slides![index], base);

describe('theme resolution', () => {
  it('uses the default preset without a theme, matching the earlier slide CSS', () => {
    expect(resolveTheme()).toEqual(themePresets.default.values);
    expect(themePresets.default.values).toMatchObject({
      background: '#fff',
      foreground: '#172033',
      accent: '#2563eb',
      muted: '#475569',
      fontSize: 28,
    });
    expect(themePresets.default.values.fontFamily).toMatch(/^Inter, ui-sans-serif, system-ui,.*sans-serif$/);
  });

  it('applies overrides on top of a preset and falls back to default for unknown presets', () => {
    expect(resolveTheme({ preset: 'paper', accent: '#b45309', fontSize: 30 })).toEqual({
      ...themePresets.paper.values,
      accent: '#b45309',
      fontSize: 30,
    });
    expect(resolveTheme({ preset: 'neon' })).toEqual(themePresets.default.values);
    expect(resolveTheme({ preset: 'dark' }).background).toBe(themePresets.dark.values.background);
  });

  it('lets headings follow an overridden body font unless they have their own', () => {
    expect(resolveTheme({ fontFamily: 'Georgia, serif' }).headingFontFamily).toBe('Georgia, serif');
    expect(resolveTheme({ fontFamily: 'Georgia, serif', headingFontFamily: 'Impact' }).headingFontFamily).toBe('Impact');
  });

  it('ignores values that cannot be written into a style attribute', () => {
    const theme = resolveTheme({ accent: 'red;position:fixed', background: '"x"', fontSize: 4, muted: '' });
    expect(theme.accent).toBe(themePresets.default.values.accent);
    expect(theme.background).toBe(themePresets.default.values.background);
    expect(theme.muted).toBe(themePresets.default.values.muted);
    expect(theme.fontSize).toBe(28);
    expect(resolveTheme({ fontSize: 250 }).fontSize).toBe(28);
  });
});

describe('theme variables in rendered slides', () => {
  it('always writes every theme variable on the canvas', async () => {
    const html = await renderSlide({ width: 1280, height: 720 }, { id: 'plain', source: '# Plain' });
    const values = themePresets.default.values;
    expect(variable(html, '--slide-background')).toBe(values.background);
    expect(variable(html, '--slide-foreground')).toBe(values.foreground);
    expect(variable(html, '--slide-accent')).toBe(values.accent);
    expect(variable(html, '--slide-muted')).toBe(values.muted);
    expect(variable(html, '--slide-font-family')).toBe(values.fontFamily);
    expect(variable(html, '--slide-heading-font-family')).toBe(values.headingFontFamily);
    expect(variable(html, '--slide-font-size')).toBe('28px');
    expect(html).toContain('width:1280px;height:720px;--slide-width:1280px;--slide-height:720px;');
  });

  it('renders a preset with overrides', async () => {
    const project = deck([{}], { theme: { preset: 'paper', accent: '#b45309', fontSize: 30 } });
    const html = await render(project, 0);
    expect(variable(html, '--slide-accent')).toBe('#b45309');
    expect(variable(html, '--slide-background')).toBe(themePresets.paper.values.background);
    expect(variable(html, '--slide-font-family')).toBe(themePresets.paper.values.fontFamily);
    expect(variable(html, '--slide-font-size')).toBe('30px');
  });

  it('replaces the theme background with the slide background on that slide only', async () => {
    const project = deck([{ background: '#fde68a' }, {}], { theme: { preset: 'dark' } });
    expect(variable(await render(project, 0), '--slide-background')).toBe('#fde68a');
    expect(variable(await render(project, 1), '--slide-background')).toBe(themePresets.dark.values.background);
    const unsafe = deck([{ background: 'red;color:blue' }]);
    expect(variable(await render(unsafe, 0), '--slide-background')).toBe('#fff');
  });
});

describe('slide layouts', () => {
  it('defines the documented layouts and their hidden master elements', () => {
    expect(Object.fromEntries(slideLayouts.map((layout) => [layout.id, layout.hide]))).toEqual({
      default: [],
      title: ['header', 'pageNumber'],
      section: ['header'],
      'two-column': [],
      image: [],
      blank: ['header', 'footer', 'pageNumber', 'logo'],
    });
  });

  it('writes data-layout on the canvas and content, defaulting to default', async () => {
    const plain = await renderSlide({ width: 1280, height: 720 }, { id: 'plain', source: '# Plain' });
    expect(plain).toMatch(/<div class="slide-canvas"[^>]* data-layout="default"/);
    expect(plain).toContain('<div class="slide-content" data-layout="default">');
    for (const layout of ['title', 'section', 'two-column', 'image', 'blank', 'custom-2']) {
      const html = await renderSlide({ width: 1280, height: 720 }, { id: 'x', source: '# X', slideLayout: layout });
      expect(html).toMatch(new RegExp(`<div class="slide-canvas"[^>]* data-layout="${layout}"`));
      expect(html).toContain(`<div class="slide-content" data-layout="${layout}">`);
    }
  });

  it('writes default for a malformed layout name', async () => {
    const html = await renderSlide({ width: 1280, height: 720 }, { id: 'x', source: '# X', slideLayout: 'Title"><b>' });
    expect(html).toContain('<div class="slide-content" data-layout="default">');
  });
});

describe('master elements', () => {
  it('renders header, footer, page number and logo from the master', async () => {
    const project = deck([{ section: 'Opening' }, {}, {}, {}, {}], { master });
    const html = await render(project, 0);
    expect(html).toContain(
      '<div class="slide-master">' +
      '<header class="slide-master-header">The open web — Opening</header>' +
      '<footer class="slide-master-footer">' +
      '<span class="slide-master-footer-text">Ada Lovelace · Analytical Engines Ltd.</span>' +
      '<span class="slide-master-page">1 / 5</span>' +
      '</footer>' +
      '<img class="slide-master-logo" src="/assets/images/logo.svg" alt=""/>' +
      '</div></div>',
    );
    expect(html.indexOf('slide-master')).toBeGreaterThan(html.indexOf('slide-content'));
    expect(/<div class="slide-master">.*data-object-id/.test(html)).toBe(false);
  });

  it('omits the master block when nothing is configured', async () => {
    expect(await render(deck([{}]), 0)).not.toContain('slide-master');
    expect(await render(deck([{}], { master: { author: 'Ada', header: '  ', footer: '' } }), 0)).not.toContain('slide-master');
  });

  it('shows only configured elements', async () => {
    const html = await render(deck([{}, {}], { master: { pageNumber: '{page}' } }), 1);
    expect(html).toContain('<div class="slide-master"><footer class="slide-master-footer"><span class="slide-master-page">2</span></footer></div>');
  });

  it('hides elements by layout default, adds slide hide and removes slide show', async () => {
    const project = deck([
      { slideLayout: 'title' },
      { slideLayout: 'section' },
      { slideLayout: 'blank' },
      { hide: ['footer', 'logo'] },
      { slideLayout: 'title', show: ['pageNumber'] },
      { slideLayout: 'blank', show: ['header', 'unknown'], hide: ['header'] },
      { slideLayout: 'two-column', hide: ['pageNumber'], show: ['pageNumber'] },
    ], { master });
    const visible = async (index: number) => {
      const html = await render(project, index);
      return {
        header: html.includes('slide-master-header'),
        footer: html.includes('slide-master-footer-text'),
        pageNumber: html.includes('slide-master-page'),
        logo: html.includes('slide-master-logo'),
      };
    };
    expect(await visible(0)).toEqual({ header: false, footer: true, pageNumber: false, logo: true });
    expect(await visible(1)).toEqual({ header: false, footer: true, pageNumber: true, logo: true });
    expect(await render(project, 2)).not.toContain('slide-master');
    expect(await visible(3)).toEqual({ header: true, footer: false, pageNumber: true, logo: false });
    expect(await visible(4)).toEqual({ header: false, footer: true, pageNumber: true, logo: true });
    expect(await visible(5)).toEqual({ header: true, footer: false, pageNumber: false, logo: false });
    expect(await visible(6)).toEqual({ header: true, footer: true, pageNumber: true, logo: true });
  });

  it('keeps the page number in the footer when the footer text is hidden', async () => {
    const html = await render(deck([{ hide: ['footer'] }], { master }), 0);
    expect(html).toContain('<footer class="slide-master-footer"><span class="slide-master-page">1 / 1</span></footer>');
  });

  it('fills placeholders with section inheritance and page / total', async () => {
    const project = deck([
      { title: 'Intro' },
      { section: 'Opening' },
      { title: 'Why' },
      { section: 'Details', title: 'How' },
      {},
    ], { master: { header: '{section}|{slide}|{date}|{unknown}', pageNumber: '{page} of {total}' } });
    const header = async (index: number) => /<header class="slide-master-header">([^<]*)<\/header>/.exec(await render(project, index))?.[1];
    expect(await header(0)).toBe('|Intro||{unknown}');
    expect(await header(1)).toBe('Opening|Slide 2||{unknown}');
    expect(await header(2)).toBe('Opening|Why||{unknown}');
    expect(await header(3)).toBe('Details|How||{unknown}');
    expect(await header(4)).toBe('Details|Slide 5||{unknown}');
    expect(await render(project, 3)).toContain('<span class="slide-master-page">4 of 5</span>');
  });

  it('omits an element whose filled template is empty', async () => {
    const html = await render(deck([{}], { master: { header: '{section}', footer: 'Footer' } }), 0);
    expect(html).not.toContain('slide-master-header');
    expect(html).toContain('<span class="slide-master-footer-text">Footer</span>');
  });

  it('uses 1 / 1 and the slide\'s own section for a slide outside the project list', async () => {
    const project = deck([{}, {}], { master: { header: '{section}', pageNumber: '{page}/{total}' } });
    const html = await renderSlide(project, { id: 'elsewhere', source: '# X', section: 'Loose' });
    expect(html).toContain('<header class="slide-master-header">Loose</header>');
    expect(html).toContain('<span class="slide-master-page">1/1</span>');
  });

  it('uses the rendered slide\'s own settings over its stale list entry', async () => {
    const project = deck([{ section: 'Old' }], { master: { header: '{section}' } });
    const html = await renderSlide(project, { ...project.slides![0], section: 'New' });
    expect(html).toContain('<header class="slide-master-header">New</header>');
  });

  it('escapes text and does not substitute placeholders inside values', async () => {
    const project = deck([{ title: '<b>{page}</b>', section: 'A & "B"' }], {
      title: "<script>alert('x')</script>",
      master: { header: '{title} {section}', footer: '{slide} <i>', logo: 'assets/images/a"b.svg' },
    });
    const html = await render(project, 0);
    expect(html).toContain(
      '<header class="slide-master-header">&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; A &amp; &quot;B&quot;</header>',
    );
    expect(html).toContain('<span class="slide-master-footer-text">&lt;b&gt;{page}&lt;/b&gt; &lt;i&gt;</span>');
    expect(html).toContain('src="/assets/images/a%22b.svg"');
    expect(html).not.toContain('<script>');
  });

  it('resolves the logo under a non-root base path', async () => {
    const project = deck([{ assetRoot: 'slides' }], { master: { logo: 'assets/images/logo.svg' } });
    expect(await render(project, 0, '/deck/')).toContain('<img class="slide-master-logo" src="/deck/assets/images/logo.svg" alt=""/>');
    expect(await render(project, 0, 'deck')).toContain('src="/deck/assets/images/logo.svg"');
    const remote = deck([{}], { master: { logo: 'https://example.com/logo.png' } });
    expect(await render(remote, 0, '/deck/')).toContain('src="https://example.com/logo.png"');
  });
});

describe('fillMasterTemplate', () => {
  it('replaces known placeholders and keeps unknown ones', () => {
    expect(fillMasterTemplate('{a}-{b}-{a}-{ c }-{}', { a: '1', b: '' })).toBe('1--1-{ c }-{}');
    expect(fillMasterTemplate('{toString}', {})).toBe('{toString}');
  });
});
