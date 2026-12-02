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
  ProjectStoreError,
  readProject,
  restoreSlide,
  saveSlideSettings,
  type Project,
} from './project.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'mekurist-skip-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function expectStoreError(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProjectStoreError);
  expect((error as ProjectStoreError).statusCode).toBe(422);
}

describe('skip in presentation.json', () => {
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
        { id: 'intro', title: 'Intro', transition: 'fade', layout: 'title' },
        { id: 'plain', title: 'Plain' },
      ],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/intro.mdx'), '# Intro\n');
    await writeFile(path.join(root, 'slides/plain.md'), '# Plain\n');
  });

  it('sets skip as true on the entry and removes it with false or null', async () => {
    const original = await readProject(root);
    expect(original.slides[1]).not.toHaveProperty('skip');
    const originalRevision = original.slides[0].revision;

    let project = await saveSlideSettings(root, { id: 'intro', revision: originalRevision, settings: { skip: true } });
    expect(project.slides[0]).toMatchObject({ skip: true, transition: 'fade', slideLayout: 'title' });
    expect(project.slides[0].revision).not.toBe(originalRevision);
    expect((await readManifest()).slides[0]).toEqual({ id: 'intro', title: 'Intro', transition: 'fade', layout: 'title', skip: true });

    project = await saveSlideSettings(root, { id: 'intro', revision: project.slides[0].revision, settings: { skip: false } });
    expect(project.slides[0]).not.toHaveProperty('skip');
    expect(project.slides[0].revision).toBe(originalRevision);
    expect((await readManifest()).slides[0]).toEqual({ id: 'intro', title: 'Intro', transition: 'fade', layout: 'title' });

    project = await saveSlideSettings(root, { id: 'plain', revision: project.slides[1].revision, settings: { skip: true } });
    project = await saveSlideSettings(root, { id: 'plain', revision: project.slides[1].revision, settings: { skip: null } });
    expect((await readManifest()).slides[1]).toEqual({ id: 'plain', title: 'Plain' });
  });

  it('keeps the revision of a slide without skip and treats skip: false as absent', async () => {
    const before = await readProject(root);
    const manifest = await readManifest();
    manifest.slides[1].skip = false;
    await writeFile(manifestPath(), JSON.stringify(manifest));
    const after = await readProject(root);
    expect(after.slides.map((slide) => slide.revision)).toEqual(before.slides.map((slide) => slide.revision));
    expect(after.slides[1]).not.toHaveProperty('skip');
  });

  it('rejects a skip that is not a boolean', async () => {
    for (const value of ['true', 1, 'yes']) {
      const manifest = await readManifest();
      manifest.slides[0].skip = value;
      await writeFile(manifestPath(), JSON.stringify(manifest));
      await expectStoreError(readProject(root));
    }
    await writeFile(manifestPath(), JSON.stringify({ ...(await readManifest()), slides: [{ id: 'intro', title: 'Intro' }] }));
    const project = await readProject(root);
    for (const skip of ['true', 1]) {
      await expectStoreError(saveSlideSettings(root, { id: 'intro', revision: project.slides[0].revision, settings: { skip } as never }));
    }
  });

  it('copies skip to a duplicate and keeps it through delete and restore', async () => {
    let project = await readProject(root);
    project = await saveSlideSettings(root, { id: 'plain', revision: project.slides[1].revision, settings: { skip: true } });
    const duplicated = await duplicateSlide(root, { id: 'plain', revision: project.slides[1].revision });
    expect(duplicated.project.slides.find((slide) => slide.id === duplicated.id)).toMatchObject({ skip: true });

    const deleted = duplicated.project.slides[1];
    project = await deleteSlide(root, { id: 'plain', revision: deleted.revision });
    project = await restoreSlide(root, {
      index: 1,
      slide: { id: deleted.id, title: deleted.title, source: deleted.source, format: deleted.format, layout: deleted.layout, skip: deleted.skip },
    });
    expect(project.slides[1]).toMatchObject({ id: 'plain', skip: true });
    expect(project.slides[1].revision).toBe(deleted.revision);
  });
});

describe('skip in presentation.mdx', () => {
  const mdxPath = () => path.join(root, 'presentation.mdx');

  beforeEach(async () => {
    await writeFile(mdxPath(), '---\ntitle: One file\n---\n\n{/* mekurist:slide id="intro" transition="fade" layout="title" section="Opening" hide="footer" show="logo" */}\n\n# Intro\n\nHello\n\n# Second\n\nWorld\n');
  });

  it('writes skip="true" after the other attributes and round-trips it', async () => {
    let project = await readProject(root);
    const originalText = await readFile(mdxPath(), 'utf8');
    const originalRevision = project.slides[0].revision;
    project = await saveSlideSettings(root, { id: 'intro', revision: originalRevision, settings: { skip: true } });
    expect(await readFile(mdxPath(), 'utf8')).toContain(
      '{/* mekurist:slide id="intro" transition="fade" layout="title" section="Opening" hide="footer" show="logo" skip="true" */}\n\n# Intro\n',
    );
    expect(project.slides[0]).toMatchObject({ skip: true, section: 'Opening' });
    expect((await readProject(root)).slides[0]).toMatchObject({ skip: true });

    project = await saveSlideSettings(root, { id: 'intro', revision: project.slides[0].revision, settings: { skip: false } });
    expect(project.slides[0]).not.toHaveProperty('skip');
    expect(project.slides[0].revision).toBe(originalRevision);
    expect(await readFile(mdxPath(), 'utf8')).toBe(originalText);

    // A slide without a marker gets one.
    project = await saveSlideSettings(root, { id: 'second', revision: project.slides[1].revision, settings: { skip: true } });
    expect(await readFile(mdxPath(), 'utf8')).toContain('{/* mekurist:slide id="second" skip="true" */}\n\n# Second\n');
    expect(project.slides[1]).toMatchObject({ id: 'second', skip: true });
  });

  it('reads skip="false" as absent and rejects other values', async () => {
    const plain = '{/* mekurist:slide id="intro" transition="fade" */}\n\n# Intro\n';
    await writeFile(mdxPath(), plain);
    const before = (await readProject(root)).slides[0].revision;
    await writeFile(mdxPath(), plain.replace('transition="fade"', 'transition="fade" skip="false"'));
    const slide = (await readProject(root)).slides[0];
    expect(slide).not.toHaveProperty('skip');
    expect(slide.revision).not.toBe(before);
    for (const value of ['yes', 'TRUE', '']) {
      await writeFile(mdxPath(), `{/* mekurist:slide id="intro" skip="${value}" */}\n\n# Intro\n`);
      await expectStoreError(readProject(root));
    }
  });

  it('keeps skip on a duplicate and on a restored slide', async () => {
    let project = await readProject(root);
    project = await saveSlideSettings(root, { id: 'intro', revision: project.slides[0].revision, settings: { skip: true } });
    const duplicated = await duplicateSlide(root, { id: 'intro', revision: project.slides[0].revision });
    expect(await readFile(mdxPath(), 'utf8')).toContain(
      `{/* mekurist:slide id="${duplicated.id}" transition="magic-move" layout="title" section="Opening" hide="footer" show="logo" skip="true" */}`,
    );
    project = await deleteSlide(root, { id: 'second', revision: duplicated.project.slides[2].revision });
    project = await restoreSlide(root, {
      index: 2,
      slide: { id: 'second', title: 'Second', source: '# Second\n\nWorld\n', layout: { version: 1, objects: {} }, skip: true },
    });
    expect(project.slides[2]).toMatchObject({ id: 'second', skip: true });
    expect(await readFile(mdxPath(), 'utf8')).toContain('{/* mekurist:slide id="second" skip="true" */}');
  });
});

describe('skip through the dev API', () => {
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

  it('sets and removes skip with PUT /api/slide-settings', async () => {
    const project: Project = JSON.parse((await request('/api/project')).body);
    const response = await request('/api/slide-settings', 'PUT', { id: 'intro', revision: project.slides[0].revision, settings: { skip: true } });
    expect(response.status).toBe(200);
    const saved: Project = JSON.parse(response.body);
    expect(saved.slides[0]).toMatchObject({ skip: true });
    for (const skip of ['true', 1, []]) {
      const malformed = await request('/api/slide-settings', 'PUT', { id: 'intro', revision: saved.slides[0].revision, settings: { skip } });
      expect(malformed.status).toBe(400);
    }
    const removed = await request('/api/slide-settings', 'PUT', { id: 'intro', revision: saved.slides[0].revision, settings: { skip: false } });
    expect(removed.status).toBe(200);
    expect(JSON.parse(removed.body).slides[0]).not.toHaveProperty('skip');
  });

  it('restores a skipped slide record', async () => {
    const project: Project = JSON.parse((await request('/api/project')).body);
    await request('/api/slides', 'DELETE', { id: 'intro', revision: project.slides[0].revision });
    const slide = { id: 'intro', title: 'Intro', source: '# Intro\n', format: 'md', layout: { version: 1, objects: {} } };
    const malformed = await request('/api/slides', 'POST', { restore: { index: 0, slide: { ...slide, skip: 'true' } } });
    expect(malformed.status).toBe(400);
    const restored = await request('/api/slides', 'POST', { restore: { index: 0, slide: { ...slide, skip: true } } });
    expect(restored.status).toBe(201);
    expect(JSON.parse(restored.body).slides[0]).toMatchObject({ id: 'intro', skip: true });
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
