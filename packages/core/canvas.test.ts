import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aspectRatioLabel,
  canvasTransform,
  convertLayout,
  scaleStyleValue,
  scaleThemeFontSize,
} from './canvas.js';
import { devApi } from './dev-api.js';
import {
  ProjectStoreError,
  readProject,
  resizeCanvas,
  restoreCanvas,
  saveLayout,
  type SlideLayout,
} from './project.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'mekurist-canvas-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function expectStoreError(promise: Promise<unknown>, status: number, message?: RegExp): Promise<void> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProjectStoreError);
  expect((error as ProjectStoreError).statusCode).toBe(status);
  if (message) expect((error as Error).message).toMatch(message);
}

/** Every file of the project, so a restore can be compared byte for byte. */
async function readTree(directory = root, prefix = ''): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(files, await readTree(path.join(directory, entry.name), `${relative}/`));
    else files[relative] = (await readFile(path.join(directory, entry.name))).toString('base64');
  }
  return files;
}

const layoutFile = (objects: SlideLayout['objects']) => `${JSON.stringify({ version: 1, objects }, null, 2)}\n`;

describe('canvas conversion', () => {
  it('scales uniformly and centers free objects', () => {
    // 16:9 to 4:3: the width limits the scale and the content is centered vertically.
    const transform = canvasTransform({ width: 1920, height: 1080 }, { width: 1440, height: 1080 }, 'scale');
    expect(transform).toEqual({ scale: 0.75, offsetX: 0, offsetY: 135 });
    const layout = convertLayout({
      version: 1,
      objects: {
        title: { position: { x: 100, y: 200 }, size: { width: 800, height: 101 }, rotation: 15, zIndex: 3 },
        tiny: { size: { width: 1, height: 1 } },
      },
    }, transform);
    expect(layout.objects.title).toEqual({ position: { x: 75, y: 285 }, size: { width: 600, height: 76 }, rotation: 15, zIndex: 3 });
    // Sizes are rounded to whole pixels and never reach zero.
    expect(layout.objects.tiny).toEqual({ size: { width: 1, height: 1 } });
  });

  it('scales Markdown flow offsets without centering them', () => {
    const transform = canvasTransform({ width: 1280, height: 720 }, { width: 1440, height: 1080 }, 'scale');
    expect(transform.scale).toBe(1.125);
    expect(transform.offsetY).toBe(135);
    const layout = convertLayout({
      version: 1,
      objects: {
        'md-block-0123456789abcdef01234567': { position: { x: 10, y: -20 }, size: { width: 101, height: 50 } },
        caption: { position: { x: 10, y: -20 } },
      },
    }, transform);
    expect(layout.objects['md-block-0123456789abcdef01234567']).toEqual({ position: { x: 11, y: -22 }, size: { width: 114, height: 56 } });
    expect(layout.objects.caption).toEqual({ position: { x: 11, y: 113 } });
  });

  it('scales pixel lengths in styles and leaves other values alone', () => {
    const scaled = convertLayout({
      version: 1,
      objects: {
        text: {
          style: {
            fontSize: 30,
            lineHeight: 1.35,
            letterSpacing: '-0.035em',
            fontWeight: 700,
            opacity: 0.5,
            color: '#123456',
            borderRadius: '18px',
            borderWidth: 3,
            boxShadow: '0 12px 32px rgba(15, 23, 42, 0.22)',
            padding: '10px 5%',
            zIndex: 4,
          },
        },
      },
    }, { scale: 0.75, offsetX: 0, offsetY: 0 });
    expect(scaled.objects.text!.style).toEqual({
      fontSize: 22.5,
      lineHeight: 1.35,
      letterSpacing: '-0.035em',
      fontWeight: 700,
      opacity: 0.5,
      color: '#123456',
      borderRadius: '13.5px',
      borderWidth: 2.25,
      boxShadow: '0 9px 24px rgba(15, 23, 42, 0.22)',
      padding: '7.5px 5%',
      zIndex: 4,
    });
    expect(scaleStyleValue('lineHeight', '40px', 0.5)).toBe('20px');
    expect(scaleStyleValue('letterSpacing', 2, 1 / 3)).toBe(0.67);
    expect(scaleStyleValue('fontSize', 20, 1)).toBe(20);
    expect(scaleStyleValue('--line-width', 4, 0.75)).toBe(3);
    expect(scaleStyleValue('--line-width', '6px', 0.5)).toBe('3px');
    expect(scaleStyleValue('--line-style', 'dashed', 0.5)).toBe('dashed');
  });

  it('keeps layouts as they are with the keep policy', () => {
    const transform = canvasTransform({ width: 1920, height: 1080 }, { width: 1440, height: 1080 }, 'keep');
    const layout: SlideLayout = { version: 1, objects: { box: { position: { x: 1800, y: 10 } } } };
    expect(convertLayout(layout, transform)).toBe(layout);
  });

  it('bounds the theme font size and labels aspect ratios', () => {
    expect(scaleThemeFontSize(28, 0.75)).toBe(21);
    expect(scaleThemeFontSize(10, 0.5)).toBe(8);
    expect(scaleThemeFontSize(190, 2)).toBe(200);
    expect(aspectRatioLabel(1280, 720)).toBe('16:9');
    expect(aspectRatioLabel(1440, 1080)).toBe('4:3');
    expect(aspectRatioLabel(1920, 1200)).toBe('16:10');
    expect(aspectRatioLabel(1000, 1000)).toBe('1:1');
  });
});

describe('split format (presentation.json)', () => {
  const manifestPath = () => path.join(root, 'presentation.json');
  const readManifest = async () => JSON.parse(await readFile(manifestPath(), 'utf8'));
  const readLayout = async (id: string) => JSON.parse(await readFile(path.join(root, `slides/${id}.layout.json`), 'utf8'));

  beforeEach(async () => {
    await mkdir(path.join(root, 'slides'));
    // Hand-formatted files: the store must not reformat them on undo.
    await writeFile(manifestPath(), `{
  "version": 1, "title": "Deck",
  "width": 1920, "height": 1080,
  "slides": [{ "id": "intro", "title": "Intro" }, { "id": "plain", "title": "Plain" }]
}
`);
    await writeFile(path.join(root, 'slides/intro.mdx'), '# Intro\n\n<Text id="title">Hello</Text>\n');
    await writeFile(path.join(root, 'slides/intro.layout.json'), `{"version":1,"objects":{
  "title": { "position": { "x": 100, "y": 200 }, "size": { "width": 800, "height": 100 }, "style": { "fontSize": 64, "borderRadius": "12px" } },
  "md-block-0123456789abcdef01234567": { "position": { "x": 40, "y": 40 } }
}}
`);
    await writeFile(path.join(root, 'slides/plain.md'), '# Plain\n');
  });

  it('scales layouts and the theme font size, then restores every byte', async () => {
    const original = await readTree();
    const project = await readProject(root);
    const result = await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080 });

    expect(result.project).toMatchObject({ width: 1440, height: 1080, theme: { fontSize: 21 } });
    const manifest = await readManifest();
    expect(manifest).toMatchObject({ width: 1440, height: 1080, theme: { fontSize: 21 } });
    expect(Object.keys(manifest)).toEqual(['version', 'title', 'width', 'height', 'theme', 'slides']);
    expect(await readLayout('intro')).toEqual({
      version: 1,
      objects: {
        'md-block-0123456789abcdef01234567': { position: { x: 30, y: 30 } },
        title: { position: { x: 75, y: 285 }, size: { width: 600, height: 75 }, style: { borderRadius: '9px', fontSize: 48 } },
      },
    });
    // A slide without a layout file does not get one.
    expect(Object.keys(await readTree())).not.toContain('slides/plain.layout.json');
    // Every slide revision covers the canvas size.
    for (const [index, slide] of result.project.slides.entries()) expect(slide.revision).not.toBe(project.slides[index]!.revision);
    expect(result.before.layouts).toEqual({ intro: expect.any(String), plain: null });
    expect(result.after.revision).not.toBe(result.before.revision);

    const undone = await restoreCanvas(root, { expect: result.after.revision, snapshot: result.before });
    expect(await readTree()).toEqual(original);
    expect(undone.snapshot).toEqual(result.before);
    expect(undone.project.slides.map((slide) => slide.revision)).toEqual(project.slides.map((slide) => slide.revision));

    const redone = await restoreCanvas(root, { expect: result.before.revision, snapshot: result.after });
    expect(redone.snapshot).toEqual(result.after);
    expect(await readManifest()).toMatchObject({ width: 1440, height: 1080 });
  });

  it('scales an existing theme font size and keeps the other theme fields', async () => {
    const manifest = await readManifest();
    await writeFile(manifestPath(), `${JSON.stringify({ ...manifest, theme: { preset: 'paper', fontSize: 30 } }, null, 2)}\n`);
    const project = await readProject(root);
    const result = await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080, policy: 'scale' });
    expect((await readManifest()).theme).toEqual({ preset: 'paper', fontSize: 22.5 });
    expect(result.project.theme).toEqual({ preset: 'paper', fontSize: 22.5 });
  });

  it('only centers content when the scale stays the same', async () => {
    const project = await readProject(root);
    await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1920, height: 1200 });
    const manifest = await readManifest();
    expect(manifest.theme).toBeUndefined();
    const layout = await readLayout('intro');
    expect(layout.objects.title).toEqual({ position: { x: 100, y: 260 }, size: { width: 800, height: 100 }, style: { borderRadius: '12px', fontSize: 64 } });
    expect(layout.objects['md-block-0123456789abcdef01234567']).toEqual({ position: { x: 40, y: 40 } });
  });

  it('keeps every layout file with the keep policy', async () => {
    const before = await readTree();
    const project = await readProject(root);
    await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080, policy: 'keep' });
    const after = await readTree();
    expect(after['slides/intro.layout.json']).toBe(before['slides/intro.layout.json']);
    expect(await readManifest()).toMatchObject({ width: 1440, height: 1080 });
    expect((await readManifest()).theme).toBeUndefined();
  });

  it('validates the size and policy', async () => {
    const { settingsRevision } = await readProject(root);
    await expectStoreError(resizeCanvas(root, { settingsRevision, width: 100, height: 1080 }), 422, /320 to 7680/);
    await expectStoreError(resizeCanvas(root, { settingsRevision, width: 1440.5, height: 1080 }), 422);
    await expectStoreError(resizeCanvas(root, { settingsRevision, width: 1440, height: 1080, policy: 'stretch' as never }), 422);
  });

  it('rejects an outdated settings revision or snapshot', async () => {
    const project = await readProject(root);
    await expectStoreError(resizeCanvas(root, { settingsRevision: 'sha256:old', width: 1440, height: 1080 }), 409);
    const result = await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080 });
    await expectStoreError(resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1280, height: 720 }), 409);

    // A layout edit after the resize makes its undo stale.
    const intro = (await readProject(root)).slides.find((slide) => slide.id === 'intro')!;
    await saveLayout(root, { id: 'intro', revision: intro.revision, layout: { version: 1, objects: {} } });
    const edited = await readTree();
    await expectStoreError(restoreCanvas(root, { expect: result.after.revision, snapshot: result.before }), 409);
    expect(await readTree()).toEqual(edited);
  });

  it('only restores the size, theme and layouts', async () => {
    const project = await readProject(root);
    const result = await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080 });
    const renamed = { ...result.before, settings: result.before.settings.replace('"Deck"', '"Other"') };
    await expectStoreError(restoreCanvas(root, { expect: result.after.revision, snapshot: renamed }), 422, /more than the slide size/);
    const badLayout = { ...result.before, layouts: { ...result.before.layouts, intro: '{"version":2}' } };
    await expectStoreError(restoreCanvas(root, { expect: result.after.revision, snapshot: badLayout }), 422);
    const otherSlides = { ...result.before, layouts: { intro: result.before.layouts.intro! } };
    await expectStoreError(restoreCanvas(root, { expect: result.after.revision, snapshot: otherSlides }), 409);
  });

  it('serves PUT /api/canvas for resizing and restoring', async () => {
    let middleware: ((request: IncomingMessage, response: ServerResponse, next: () => void) => void) | undefined;
    devApi({ root }).configureServer({ config: { root }, middlewares: { use: (handler) => { middleware = handler; } } });
    const put = (body: unknown) => new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
      const incoming = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        method: 'PUT',
        url: '/api/canvas',
        headers: { host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321', 'content-type': 'application/json' },
      }) as unknown as IncomingMessage;
      const outgoing = {
        statusCode: 200,
        setHeader() {},
        end(text = '') { resolve({ status: this.statusCode, body: JSON.parse(String(text) || '{}') }); },
      };
      middleware!(incoming, outgoing as unknown as ServerResponse, () => resolve({ status: 404, body: {} }));
    });
    const original = await readTree();
    const { settingsRevision } = await readProject(root);
    expect((await put({ settingsRevision, width: '1440', height: 1080 })).status).toBe(400);
    expect((await put({ settingsRevision, width: 1440, height: 1080, policy: 'stretch' })).status).toBe(400);
    const resized = await put({ settingsRevision, width: 1440, height: 1080, policy: 'scale' });
    expect(resized.status).toBe(200);
    expect(resized.body.project).toMatchObject({ width: 1440, height: 1080 });
    const { before, after } = resized.body as { before: { revision: string }; after: { revision: string } };
    expect((await put({ settingsRevision, width: 1280, height: 720 })).status).toBe(409);
    expect((await put({ expect: before.revision, restore: before })).status).toBe(409);
    const restored = await put({ expect: after.revision, restore: before });
    expect(restored.status).toBe(200);
    expect(await readTree()).toEqual(original);
  });
});

describe('single-file format (presentation.mdx)', () => {
  const mdxPath = () => path.join(root, 'presentation.mdx');
  const body = '# Intro\n\n<Text id="title">Hello</Text>\n\n# Second\n\nText.\n';

  it('rewrites only the frontmatter size and theme and restores every byte', async () => {
    const source = `---\ntitle: Deck # keep this comment\nwidth: 1920\nheight: 1080\ntheme:\n  preset: dark\n---\n\n${body}`;
    await writeFile(mdxPath(), source);
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'slides/intro.layout.json'), layoutFile({ title: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } } }));
    const original = await readTree();
    const project = await readProject(root);

    const result = await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080 });
    const text = await readFile(mdxPath(), 'utf8');
    expect(text.endsWith(`---\n\n${body}`)).toBe(true);
    expect(text).toContain('title: Deck # keep this comment\nwidth: 1440\nheight: 1080\n');
    expect(result.project).toMatchObject({ width: 1440, height: 1080, theme: { preset: 'dark', fontSize: 21 } });
    expect(JSON.parse(await readFile(path.join(root, 'slides/intro.layout.json'), 'utf8')).objects.title)
      .toEqual({ position: { x: 0, y: 135 }, size: { width: 1440, height: 810 } });
    expect(result.before.format).toBe('single-mdx');
    expect(result.before.settings.endsWith('---\n\n')).toBe(true);

    await restoreCanvas(root, { expect: result.after.revision, snapshot: result.before });
    expect(await readTree()).toEqual(original);
  });

  it('adds frontmatter when there is none and removes it again on undo', async () => {
    await writeFile(mdxPath(), `﻿${body}`);
    const original = await readTree();
    const project = await readProject(root);
    expect(project).toMatchObject({ width: 1920, height: 1080 });

    const result = await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1280, height: 720, policy: 'keep' });
    const bytes = await readFile(mdxPath());
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(bytes.toString('utf8')).toBe(`﻿---\nwidth: 1280\nheight: 720\n---\n\n${body}`);
    expect(result.before.settings).toBe('');
    expect(result.project.theme).toEqual({});

    await restoreCanvas(root, { expect: result.after.revision, snapshot: result.before });
    expect(await readTree()).toEqual(original);
  });

  it('leaves the slide text alone when the body changed after the resize', async () => {
    await writeFile(mdxPath(), `---\nwidth: 1920\nheight: 1080\n---\n${body}`);
    const project = await readProject(root);
    const result = await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080 });
    const edited = (await readFile(mdxPath(), 'utf8')).replace('Text.', 'Changed text.');
    await writeFile(mdxPath(), edited);
    await restoreCanvas(root, { expect: result.after.revision, snapshot: result.before });
    expect(await readFile(mdxPath(), 'utf8')).toBe(`---\nwidth: 1920\nheight: 1080\n---\n${body.replace('Text.', 'Changed text.')}`);
  });
});
