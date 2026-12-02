import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { devApi } from './dev-api.js';
import {
  deleteSlide,
  duplicateSlide,
  moveSlide,
  ProjectStoreError,
  readProject,
  restoreSlide,
  RevisionConflictError,
  saveLayout,
  savePresentationSettings,
  saveSlideSettings,
  saveSlideTransition,
  type Project,
} from './project.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'mekurist-settings-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The slide revision as calculated before slide settings existed. */
function legacyRevision(
  slide: { id: string; title: string; transition?: string },
  canvas: string,
  format: 'md' | 'mdx',
  source: Buffer,
  layout?: Buffer,
): string {
  const hash = createHash('sha256');
  const add = (label: string, bytes: Buffer | string): void => {
    const content = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
    hash.update(label).update('\0').update(String(content.byteLength)).update('\0').update(content).update('\0');
  };
  add('id', slide.id);
  add('title', slide.title);
  add('transition', slide.transition ?? '');
  add('canvas', canvas);
  add('source-format', format);
  add('source', source);
  add('layout-presence', layout ? 'present' : 'absent');
  if (layout) add('layout', layout);
  return `sha256:${hash.digest('hex')}`;
}

async function expectStoreError(promise: Promise<unknown>, status = 422, message?: RegExp): Promise<void> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProjectStoreError);
  expect((error as ProjectStoreError).statusCode).toBe(status);
  if (message) expect((error as Error).message).toMatch(message);
}

describe('split format (presentation.json)', () => {
  const manifestPath = () => path.join(root, 'presentation.json');
  const readManifest = async () => JSON.parse(await readFile(manifestPath(), 'utf8'));

  beforeEach(async () => {
    await mkdir(path.join(root, 'slides'));
    await writeFile(manifestPath(), `${JSON.stringify({
      version: 1,
      title: 'Deck',
      width: 1920,
      height: 1080,
      slides: [
        { id: 'intro', title: 'Intro', note: 'keep me', transition: 'fade' },
        { id: 'plain', title: 'Plain' },
      ],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/intro.mdx'), '# Intro\n');
    await writeFile(path.join(root, 'slides/plain.md'), '# Plain\n');
    await writeFile(path.join(root, 'slides/plain.layout.json'), '{"version":1,"objects":{}}\n');
  });

  it('reads defaults when theme, master and slide settings are absent', async () => {
    const project = await readProject(root);
    expect(project.theme).toEqual({});
    expect(project.master).toEqual({});
    expect(project.settingsRevision).toMatch(/^sha256:[a-f0-9]{64}$/);
    for (const slide of project.slides) {
      for (const key of ['slideLayout', 'section', 'background', 'hide', 'show']) expect(slide).not.toHaveProperty(key);
    }
  });

  it('keeps the earlier revision for slides without settings', async () => {
    const before = await readProject(root);
    expect(before.slides[0].revision).toBe(legacyRevision(
      { id: 'intro', title: 'Intro', transition: 'fade' }, '1920x1080', 'mdx', Buffer.from('# Intro\n'),
    ));
    expect(before.slides[1].revision).toBe(legacyRevision(
      { id: 'plain', title: 'Plain' }, '1920x1080', 'md', Buffer.from('# Plain\n'),
      await readFile(path.join(root, 'slides/plain.layout.json')),
    ));

    const manifest = await readManifest();
    manifest.theme = { preset: 'dark' };
    manifest.master = { footer: '{page}' };
    await writeFile(manifestPath(), JSON.stringify(manifest));
    const after = await readProject(root);
    expect(after.slides.map((slide) => slide.revision)).toEqual(before.slides.map((slide) => slide.revision));
    expect(after.settingsRevision).not.toBe(before.settingsRevision);
  });

  it('reads theme, master and slide settings from the manifest', async () => {
    const manifest = await readManifest();
    manifest.theme = { preset: 'paper', accent: '#b45309', fontFamily: "Georgia, 'Times New Roman', serif", fontSize: 30 };
    manifest.master = { author: 'Ada', date: '2026-12-03', footer: '{author}', pageNumber: '{page} / {total}', logo: 'assets/images/logo.svg' };
    manifest.slides[0] = { ...manifest.slides[0], layout: 'title', section: 'Opening', background: 'rgb(0 0 0)', hide: ['footer'], show: ['header', 'pageNumber'] };
    await writeFile(manifestPath(), JSON.stringify(manifest));
    const project = await readProject(root);
    expect(project.theme).toEqual(manifest.theme);
    expect(project.master).toEqual(manifest.master);
    expect(project.slides[0]).toMatchObject({
      transition: 'fade', slideLayout: 'title', section: 'Opening', background: 'rgb(0 0 0)', hide: ['footer'], show: ['header', 'pageNumber'],
    });
    expect(project.slides[0].layout).toEqual({ version: 1, objects: {} });
  });

  it('rejects invalid settings in presentation.json', async () => {
    const cases: [string, (manifest: { slides: Record<string, unknown>[]; theme?: unknown; master?: unknown }) => void][] = [
      ['layout name', (manifest) => { manifest.slides[0].layout = 'Two Column'; }],
      ['hide element', (manifest) => { manifest.slides[0].hide = ['title']; }],
      ['duplicate show element', (manifest) => { manifest.slides[0].show = ['logo', 'logo']; }],
      ['background', (manifest) => { manifest.slides[0].background = 'red;color:blue'; }],
      ['section line break', (manifest) => { manifest.slides[0].section = 'a\nb'; }],
      ['theme preset', (manifest) => { manifest.theme = { preset: 'neon' }; }],
      ['theme font size', (manifest) => { manifest.theme = { fontSize: 201 }; }],
      ['theme unknown field', (manifest) => { manifest.theme = { colour: 'red' }; }],
      ['theme color characters', (manifest) => { manifest.theme = { accent: 'red}' }; }],
      ['theme color length', (manifest) => { manifest.theme = { accent: 'a'.repeat(201) }; }],
      ['theme array', (manifest) => { manifest.theme = ['dark']; }],
      ['master text length', (manifest) => { manifest.master = { footer: 'x'.repeat(301) }; }],
      ['master line break', (manifest) => { manifest.master = { header: 'a\r\nb' }; }],
      ['master logo', (manifest) => { manifest.master = { logo: '../secret.svg' }; }],
      ['master number', (manifest) => { manifest.master = { author: 42 }; }],
    ];
    const original = await readFile(manifestPath(), 'utf8');
    for (const [name, mutate] of cases) {
      const manifest = JSON.parse(original);
      mutate(manifest);
      await writeFile(manifestPath(), JSON.stringify(manifest));
      await expectStoreError(readProject(root)).catch((error) => {
        throw new Error(`${name}: ${error}`);
      });
    }
    const manifest = JSON.parse(original);
    manifest.master = { footer: 'x'.repeat(300), logo: '' };
    await writeFile(manifestPath(), JSON.stringify(manifest));
    await expect(readProject(root)).resolves.toBeTruthy();
  });

  it('saves slide settings with per-key semantics and keeps unrelated keys in order', async () => {
    let project = await readProject(root);
    project = await saveSlideSettings(root, {
      id: 'intro',
      revision: project.slides[0].revision,
      settings: { layout: 'two-column', section: 'Opening', hide: ['footer', 'logo'] },
    });
    expect(project.slides[0]).toMatchObject({ transition: 'fade', slideLayout: 'two-column', section: 'Opening', hide: ['footer', 'logo'] });
    let entry = (await readManifest()).slides[0];
    expect(Object.keys(entry)).toEqual(['id', 'title', 'note', 'transition', 'layout', 'section', 'hide']);
    expect(entry.note).toBe('keep me');

    const before = project.slides[0].revision;
    project = await saveSlideSettings(root, {
      id: 'intro',
      revision: before,
      settings: { section: null, hide: [], background: '#123456', layout: 'title' },
    });
    expect(project.slides[0].revision).not.toBe(before);
    expect(project.slides[0]).not.toHaveProperty('section');
    expect(project.slides[0]).not.toHaveProperty('hide');
    expect(project.slides[0]).toMatchObject({ transition: 'fade', slideLayout: 'title', background: '#123456' });
    entry = (await readManifest()).slides[0];
    expect(Object.keys(entry)).toEqual(['id', 'title', 'note', 'transition', 'layout', 'background']);

    // An unchanged request leaves the file alone.
    const bytes = await readFile(manifestPath());
    const same = await saveSlideSettings(root, { id: 'intro', revision: project.slides[0].revision, settings: { layout: 'title' } });
    expect(same.slides[0].revision).toBe(project.slides[0].revision);
    expect(await readFile(manifestPath())).toEqual(bytes);
  });

  it('rejects stale revisions and invalid slide settings', async () => {
    const project = await readProject(root);
    const { revision } = project.slides[0];
    await saveSlideSettings(root, { id: 'intro', revision, settings: { layout: 'title' } });
    await expect(saveSlideSettings(root, { id: 'intro', revision, settings: { layout: 'section' } }))
      .rejects.toBeInstanceOf(RevisionConflictError);
    await expect(saveSlideSettings(root, { id: 'missing', revision, settings: {} }))
      .rejects.toBeInstanceOf(RevisionConflictError);

    const current = (await readProject(root)).slides[0].revision;
    const invalid: unknown[] = [
      { layout: 'Title' },
      { layout: '' },
      { background: 'red; color: blue' },
      { background: '' },
      { hide: ['header', 'title'] },
      { hide: 'header' },
      { show: ['logo', 'logo'] },
      { section: 'two\nlines' },
      { section: 'x'.repeat(301) },
      { transition: 'spin' },
      { color: 'red' },
      'title',
    ];
    for (const settings of invalid) {
      await expectStoreError(saveSlideSettings(root, { id: 'intro', revision: current, settings: settings as never }));
    }
  });

  it('keeps saveSlideTransition behaviour on top of slide settings', async () => {
    let project = await readProject(root);
    project = await saveSlideSettings(root, { id: 'intro', revision: project.slides[0].revision, settings: { layout: 'title' } });
    project = await saveSlideTransition(root, { id: 'intro', revision: project.slides[0].revision, transition: 'magic-move' });
    expect(project.slides[0]).toMatchObject({ transition: 'magic-move', slideLayout: 'title' });
    project = await saveSlideTransition(root, { id: 'intro', revision: project.slides[0].revision, transition: 'none' });
    expect(project.slides[0]).not.toHaveProperty('transition');
    expect((await readManifest()).slides[0]).toEqual({ id: 'intro', title: 'Intro', note: 'keep me', layout: 'title' });
    await expectStoreError(saveSlideTransition(root, { id: 'intro', revision: project.slides[0].revision, transition: 'spin' as never }));
  });

  it('saves presentation settings and places new keys before the slides', async () => {
    let project = await readProject(root);
    const slideRevisions = project.slides.map((slide) => slide.revision);
    project = await savePresentationSettings(root, {
      settingsRevision: project.settingsRevision,
      theme: { preset: 'paper', accent: '#b45309', fontSize: 30 },
      master: { author: 'Ada', footer: '{author}' },
    });
    expect(project.theme).toEqual({ preset: 'paper', accent: '#b45309', fontSize: 30 });
    expect(project.master).toEqual({ author: 'Ada', footer: '{author}' });
    expect(project.slides.map((slide) => slide.revision)).toEqual(slideRevisions);
    expect(Object.keys(await readManifest())).toEqual(['version', 'title', 'width', 'height', 'theme', 'master', 'slides']);

    // A given object replaces the whole setting; a missing key keeps it.
    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, theme: { preset: 'dark' } });
    expect(project.theme).toEqual({ preset: 'dark' });
    expect(project.master).toEqual({ author: 'Ada', footer: '{author}' });

    // null removes the setting.
    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, master: null });
    expect(project.master).toEqual({});
    const manifest = await readManifest();
    expect(manifest).not.toHaveProperty('master');
    expect(manifest.slides[0].note).toBe('keep me');
  });

  it('rejects an outdated settings revision and invalid presentation settings', async () => {
    const project = await readProject(root);
    const manifest = await readManifest();
    await writeFile(manifestPath(), JSON.stringify({ ...manifest, title: 'Renamed' }));
    const renamed = await readProject(root);
    expect(renamed.settingsRevision).not.toBe(project.settingsRevision);
    const conflict = savePresentationSettings(root, { settingsRevision: project.settingsRevision, theme: { preset: 'dark' } });
    await expect(conflict).rejects.toBeInstanceOf(RevisionConflictError);
    await expectStoreError(savePresentationSettings(root, { settingsRevision: project.settingsRevision, theme: { preset: 'dark' } }), 409);

    const invalid: [unknown, unknown][] = [
      [{ fontSize: 7 }, undefined],
      [{ fontSize: '30' }, undefined],
      [{ accent: 'red"' }, undefined],
      [{ fontFamily: '<script>' }, undefined],
      [{ preset: 'neon' }, undefined],
      [undefined, { footer: 'one\ntwo' }],
      [undefined, { logo: 'public/assets/logo.svg' }],
      [undefined, { title: 'unknown key' }],
      ['dark', undefined],
    ];
    for (const [theme, master] of invalid) {
      await expectStoreError(savePresentationSettings(root, {
        settingsRevision: renamed.settingsRevision,
        ...(theme !== undefined ? { theme: theme as never } : {}),
        ...(master !== undefined ? { master: master as never } : {}),
      }));
    }
  });

  it('keeps settings when duplicating, moving, deleting and restoring slides', async () => {
    let project = await readProject(root);
    project = await saveSlideSettings(root, {
      id: 'intro',
      revision: project.slides[0].revision,
      settings: { layout: 'section', section: 'Part 1', background: '#000', hide: ['header'], show: ['logo'] },
    });
    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, theme: { preset: 'dark' } });
    const settings = { slideLayout: 'section', section: 'Part 1', background: '#000', hide: ['header'], show: ['logo'] };

    const duplicated = await duplicateSlide(root, { id: 'intro', revision: project.slides[0].revision });
    expect(duplicated.project.slides[1]).toMatchObject({ ...settings, transition: 'magic-move' });

    project = await moveSlide(root, { id: 'intro', toIndex: 2 });
    expect(project.slides.map((slide) => slide.id)).toEqual([duplicated.id, 'plain', 'intro']);
    expect(project.slides[2]).toMatchObject(settings);
    expect(project.theme).toEqual({ preset: 'dark' });

    const deleted = project.slides[2];
    project = await deleteSlide(root, { id: 'intro', revision: deleted.revision });
    expect(project.theme).toEqual({ preset: 'dark' });
    project = await restoreSlide(root, {
      index: 0,
      slide: {
        id: deleted.id,
        title: deleted.title,
        source: deleted.source,
        format: deleted.format,
        layout: deleted.layout,
        transition: deleted.transition,
        slideLayout: deleted.slideLayout,
        section: deleted.section,
        background: deleted.background,
        hide: deleted.hide,
        show: deleted.show,
      },
    });
    expect(project.slides[0]).toMatchObject({ id: 'intro', ...settings, transition: 'fade' });
    expect(project.slides[0].revision).toBe(deleted.revision);
    expect((await readManifest()).slides[0]).toEqual({
      id: 'intro', title: 'Intro', transition: 'fade', layout: 'section', section: 'Part 1', background: '#000', hide: ['header'], show: ['logo'],
    });

    await expectStoreError(restoreSlide(root, {
      index: 0,
      slide: { id: 'other', title: 'Other', source: '# Other\n', layout: { version: 1, objects: {} }, slideLayout: 'Bad Name' },
    }));
  });
});

describe('single-file format (presentation.mdx)', () => {
  const mdxPath = () => path.join(root, 'presentation.mdx');
  const body = '\n{/* mekurist:slide id="intro" transition="fade" layout="title" section="Opening" hide="footer, logo" */}\n\n# Intro\n\nHello\n\n# Second\n\nWorld\n';

  beforeEach(async () => {
    await writeFile(mdxPath(), `---\ntitle: One file # the deck title\nwidth: 1280\nheight: 720\ntags:\n  - a\n  - b\n---\n${body}`);
  });

  it('reads marker attributes and frontmatter settings', async () => {
    await writeFile(mdxPath(), `---\ntitle: One file\ntheme:\n  preset: paper\n  fontSize: 28\nmaster:\n  date: 2026-12-03\n  footer: "{author}"\n---\n${body}`);
    const project = await readProject(root);
    expect(project.theme).toEqual({ preset: 'paper', fontSize: 28 });
    expect(project.master).toEqual({ date: '2026-12-03', footer: '{author}' });
    expect(project.slides[0]).toMatchObject({
      id: 'intro', transition: 'fade', slideLayout: 'title', section: 'Opening', hide: ['footer', 'logo'],
    });
    expect(project.slides[1].id).toBe('second');
    for (const key of ['slideLayout', 'section', 'background', 'hide', 'show', 'transition']) {
      expect(project.slides[1]).not.toHaveProperty(key);
    }
  });

  it('keeps the earlier revision for a slide without settings', async () => {
    await writeFile(mdxPath(), '{/* mekurist:slide id="intro" transition="fade" */}\n\n# Intro\n');
    const source = '{/* mekurist:slide id="intro" transition="fade" */}\n\n# Intro\n';
    const project = await readProject(root);
    expect(project.slides[0].revision).toBe(legacyRevision(
      { id: 'intro', title: 'Intro', transition: 'fade' }, '1920x1080', 'mdx', Buffer.from(source),
    ));
  });

  it('rejects malformed or invalid markers', async () => {
    const markers = [
      '{/* mekurist:slide id="intro" colour="red" */}',
      '{/* mekurist:slide id="intro" layout="title" layout="section" */}',
      '{/* mekurist:slide layout="title" */}',
      '{/* mekurist:slide id="intro" layout=title */}',
      '{/* mekurist:slide id="intro" layout="Title" */}',
      '{/* mekurist:slide id="intro" hide="footer,title" */}',
      '{/* mekurist:slide id="intro" transition="spin" */}',
    ];
    for (const marker of markers) {
      await writeFile(mdxPath(), `${marker}\n\n# Intro\n`);
      await expectStoreError(readProject(root));
    }
  });

  it('rewrites the marker in the documented attribute order and round-trips it', async () => {
    let project = await readProject(root);
    project = await saveSlideSettings(root, {
      id: 'intro',
      revision: project.slides[0].revision,
      settings: { show: ['pageNumber'], background: '#fff', section: null, hide: ['footer'] },
    });
    let text = await readFile(mdxPath(), 'utf8');
    expect(text).toContain('{/* mekurist:slide id="intro" transition="fade" layout="title" background="#fff" hide="footer" show="pageNumber" */}\n\n# Intro\n\nHello\n');
    expect(project.slides[0]).toMatchObject({ transition: 'fade', slideLayout: 'title', background: '#fff', hide: ['footer'], show: ['pageNumber'] });
    expect(project.slides[0]).not.toHaveProperty('section');

    project = await saveSlideSettings(root, {
      id: 'second',
      revision: project.slides[1].revision,
      settings: { layout: 'two-column', hide: ['header', 'logo'], section: 'Part 2' },
    });
    text = await readFile(mdxPath(), 'utf8');
    expect(text).toContain('{/* mekurist:slide id="second" layout="two-column" section="Part 2" hide="header,logo" */}\n\n# Second\n');
    expect(project.slides[1]).toMatchObject({ id: 'second', slideLayout: 'two-column', section: 'Part 2', hide: ['header', 'logo'] });

    // Values that cannot be written as marker attributes.
    for (const section of ['say "hi"', 'a */ b']) {
      await expectStoreError(saveSlideSettings(root, { id: 'second', revision: project.slides[1].revision, settings: { section } }));
    }
    expect(await readFile(mdxPath(), 'utf8')).toBe(text);

    project = await saveSlideTransition(root, { id: 'second', revision: project.slides[1].revision, transition: 'text-only' });
    expect(await readFile(mdxPath(), 'utf8')).toContain('{/* mekurist:slide id="second" transition="text-only" layout="two-column" section="Part 2" hide="header,logo" */}');
    expect(project.slides[1]).toMatchObject({ transition: 'text-only', slideLayout: 'two-column' });
  });

  it('keeps marker attributes through layout saves, moves and duplicates', async () => {
    let project = await readProject(root);
    const settings = { transition: 'fade', slideLayout: 'title', section: 'Opening', hide: ['footer', 'logo'] };
    project = await saveLayout(root, {
      id: 'intro', revision: project.slides[0].revision, layout: { version: 1, objects: { 'markdown:1': { position: { x: 10, y: 20 } } } },
    });
    expect(project.slides[0]).toMatchObject(settings);

    project = await moveSlide(root, { id: 'intro', toIndex: 1 });
    expect(project.slides.map((slide) => slide.id)).toEqual(['second', 'intro']);
    expect(project.slides[1]).toMatchObject(settings);

    const duplicated = await duplicateSlide(root, { id: 'intro', revision: project.slides[1].revision });
    const copy = duplicated.project.slides.find((slide) => slide.id === duplicated.id)!;
    expect(copy).toMatchObject({ ...settings, transition: 'magic-move', title: 'Copy of Intro' });
    expect(await readFile(mdxPath(), 'utf8'))
      .toContain(`{/* mekurist:slide id="${duplicated.id}" transition="magic-move" layout="title" section="Opening" hide="footer,logo" */}`);
  });

  it('restores a deleted slide with its settings', async () => {
    let project = await readProject(root);
    const deleted = project.slides[0];
    project = await deleteSlide(root, { id: 'intro', revision: deleted.revision });
    expect(project.slides.map((slide) => slide.id)).toEqual(['second']);
    project = await restoreSlide(root, {
      index: 0,
      slide: {
        id: 'intro', title: 'Intro', source: '# Intro\n\nHello\n', layout: deleted.layout,
        transition: 'fade', slideLayout: 'title', section: 'Opening', hide: ['footer', 'logo'],
      },
    });
    expect(project.slides[0]).toMatchObject({ id: 'intro', transition: 'fade', slideLayout: 'title', section: 'Opening', hide: ['footer', 'logo'] });
  });

  it('rewrites only the frontmatter and keeps other keys, comments and the body bytes', async () => {
    let project = await readProject(root);
    const slideRevisions = project.slides.map((slide) => slide.revision);
    project = await savePresentationSettings(root, {
      settingsRevision: project.settingsRevision,
      theme: { preset: 'paper', fontFamily: "Georgia, 'Times New Roman', serif" },
      master: { date: '2026-12-03', header: '{title} — {section}', footer: 'a: b' },
    });
    let text = await readFile(mdxPath(), 'utf8');
    expect(text.endsWith(`---\n${body}`)).toBe(true);
    expect(text.startsWith('---\ntitle: One file # the deck title\nwidth: 1280\nheight: 720\ntags:\n  - a\n  - b\ntheme:\n')).toBe(true);
    expect(project.title).toBe('One file');
    expect(project.theme).toEqual({ preset: 'paper', fontFamily: "Georgia, 'Times New Roman', serif" });
    expect(project.master).toEqual({ date: '2026-12-03', header: '{title} — {section}', footer: 'a: b' });
    expect(project.slides.map((slide) => slide.revision)).toEqual(slideRevisions);

    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, theme: { accent: 'tomato' } });
    expect(project.theme).toEqual({ accent: 'tomato' });
    expect(project.master.footer).toBe('a: b');

    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, theme: null, master: null });
    text = await readFile(mdxPath(), 'utf8');
    expect(text).toBe(`---\ntitle: One file # the deck title\nwidth: 1280\nheight: 720\ntags:\n  - a\n  - b\n---\n${body}`);
    expect(project.theme).toEqual({});
    expect(project.master).toEqual({});

    await expect(savePresentationSettings(root, { settingsRevision: 'sha256:old', theme: { preset: 'dark' } }))
      .rejects.toBeInstanceOf(RevisionConflictError);
  });

  it('replaces settings written in the middle of the frontmatter', async () => {
    await writeFile(mdxPath(), `---\ntitle: Deck\ntheme:\n  preset: dark # night\n  accent: red\n\n# Canvas\nwidth: 1280\n---\n${body}`);
    let project = await readProject(root);
    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, theme: { preset: 'paper' } });
    expect(await readFile(mdxPath(), 'utf8')).toBe(`---\ntitle: Deck\ntheme:\n  preset: paper\n\n# Canvas\nwidth: 1280\n---\n${body}`);
    expect(project).toMatchObject({ width: 1280, theme: { preset: 'paper' } });
  });

  it('adds a frontmatter block when there is none and keeps CRLF and the BOM', async () => {
    const source = '﻿# Intro\r\n\r\nHello\r\n';
    await writeFile(mdxPath(), source);
    let project = await readProject(root);
    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, master: { footer: '{page}' } });
    const text = await readFile(mdxPath(), 'utf8');
    expect(text).toBe("﻿---\r\nmaster:\r\n  footer: '{page}'\r\n---\r\n\r\n# Intro\r\n\r\nHello\r\n");
    expect(project.master).toEqual({ footer: '{page}' });
    expect(project.slides[0].title).toBe('Intro');

    project = await savePresentationSettings(root, { settingsRevision: project.settingsRevision, master: null });
    expect(await readFile(mdxPath(), 'utf8')).toBe('﻿\r\n# Intro\r\n\r\nHello\r\n');
    expect(project.master).toEqual({});
  });

  it('rejects invalid frontmatter settings', async () => {
    for (const yaml of ['theme:\n  fontSize: 300', 'theme: dark', 'master:\n  footer: [1]', 'theme:\n  accent: "a;b"']) {
      await writeFile(mdxPath(), `---\n${yaml}\n---\n${body}`);
      await expectStoreError(readProject(root));
    }
  });
});

describe('dev API settings routes', () => {
  let middleware: ((request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void) => void) | undefined;

  beforeEach(async () => {
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), JSON.stringify({
      version: 1, title: 'API', width: 1280, height: 720, slides: [{ id: 'intro', title: 'Intro' }],
    }));
    await writeFile(path.join(root, 'slides/intro.md'), '# Intro\n');
    const plugin = devApi({ root });
    plugin.configureServer({ config: { root }, middlewares: { use: (handler) => { middleware = handler; } } });
  });

  it('saves slide settings and returns the project', async () => {
    const project: Project = JSON.parse((await request('/api/project')).body);
    const response = await request('/api/slide-settings', 'PUT', {
      id: 'intro', revision: project.slides[0].revision, settings: { layout: 'title', hide: ['footer'], section: null },
    });
    expect(response.status).toBe(200);
    const saved: Project = JSON.parse(response.body);
    expect(saved.slides[0]).toMatchObject({ slideLayout: 'title', hide: ['footer'] });

    const stale = await request('/api/slide-settings', 'PUT', { id: 'intro', revision: project.slides[0].revision, settings: { layout: 'blank' } });
    expect(stale.status).toBe(409);
    const invalid = await request('/api/slide-settings', 'PUT', { id: 'intro', revision: saved.slides[0].revision, settings: { layout: 'Bad' } });
    expect(invalid.status).toBe(422);
    for (const settings of [{ colour: 'red' }, { hide: 'footer' }, { layout: 3 }, null, ['layout']]) {
      const malformed = await request('/api/slide-settings', 'PUT', { id: 'intro', revision: saved.slides[0].revision, settings });
      expect(malformed.status).toBe(400);
    }
    expect((await request('/api/slide-settings')).status).toBe(405);
  });

  it('saves presentation settings and returns the project', async () => {
    const project: Project = JSON.parse((await request('/api/project')).body);
    expect(project).toMatchObject({ theme: {}, master: {} });
    const response = await request('/api/presentation', 'PUT', {
      settingsRevision: project.settingsRevision, theme: { preset: 'dark' }, master: { footer: '{page} / {total}' },
    });
    expect(response.status).toBe(200);
    const saved: Project = JSON.parse(response.body);
    expect(saved).toMatchObject({ theme: { preset: 'dark' }, master: { footer: '{page} / {total}' } });
    expect(saved.settingsRevision).not.toBe(project.settingsRevision);

    const stale = await request('/api/presentation', 'PUT', { settingsRevision: project.settingsRevision, theme: null });
    expect(stale.status).toBe(409);
    const invalid = await request('/api/presentation', 'PUT', { settingsRevision: saved.settingsRevision, theme: { fontSize: 1 } });
    expect(invalid.status).toBe(422);
    for (const body of [{ theme: {} }, { settingsRevision: saved.settingsRevision, theme: 'dark' }, { settingsRevision: saved.settingsRevision, master: [] }]) {
      expect((await request('/api/presentation', 'PUT', body)).status).toBe(400);
    }
    const removed = await request('/api/presentation', 'PUT', { settingsRevision: saved.settingsRevision, theme: null });
    expect(JSON.parse(removed.body)).toMatchObject({ theme: {}, master: { footer: '{page} / {total}' } });
  });

  it('restores a slide record with settings', async () => {
    const project: Project = JSON.parse((await request('/api/project')).body);
    await request('/api/slides', 'DELETE', { id: 'intro', revision: project.slides[0].revision });
    const slide = { id: 'intro', title: 'Intro', source: '# Intro\n', format: 'md', layout: { version: 1, objects: {} } };
    const malformed = await request('/api/slides', 'POST', { restore: { index: 0, slide: { ...slide, hide: 'footer' } } });
    expect(malformed.status).toBe(400);
    const restored = await request('/api/slides', 'POST', {
      restore: { index: 0, slide: { ...slide, slideLayout: 'title', section: 'Opening', background: '#000', hide: ['footer'], show: ['logo'] } },
    });
    expect(restored.status).toBe(201);
    expect(JSON.parse(restored.body).slides[0]).toMatchObject({
      slideLayout: 'title', section: 'Opening', background: '#000', hide: ['footer'], show: ['logo'],
    });
  });

  async function request(url: string, method = 'GET', body?: unknown): Promise<{ status: number; body: string }> {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const incoming = Object.assign(Readable.from(chunks), {
      method,
      url,
      headers: {
        host: '127.0.0.1:4321',
        ...(method === 'GET' ? {} : { origin: 'http://127.0.0.1:4321', 'content-type': 'application/json' }),
      },
    }) as unknown as IncomingMessage;
    return new Promise((resolve) => {
      const outgoing = {
        statusCode: 200,
        setHeader() {},
        end(text = '') { resolve({ status: this.statusCode, body: String(text) }); },
      };
      if (!middleware) throw new Error('Vite middleware was not registered.');
      middleware(incoming, outgoing as unknown as ServerResponse, () => {
        outgoing.statusCode = 404;
        outgoing.end();
      });
    });
  }
});
