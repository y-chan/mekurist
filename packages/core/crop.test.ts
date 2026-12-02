import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canvasTransform, convertLayout } from './canvas.js';
import { ProjectStoreError, readProject, resizeCanvas, saveLayout } from './project.js';
import { effectiveCrop, isFullCrop, isImageCrop, sameCrop } from '../sdk/crop.js';

describe('crop values', () => {
  it('accepts regions inside the image with a positive size', () => {
    expect(isImageCrop({ x: 0, y: 0, width: 1, height: 1 })).toBe(true);
    expect(isImageCrop({ x: 0.2667, y: 0.1, width: 0.7333, height: 0.9 })).toBe(true);
    for (const value of [
      null, [], {}, { x: 0, y: 0, width: 1 }, { x: -0.1, y: 0, width: 0.5, height: 0.5 }, { x: 0, y: 0, width: 0, height: 0.5 },
      { x: 0.6, y: 0, width: 0.5, height: 0.5 }, { x: 0, y: 0.5, width: 0.5, height: 0.6 }, { x: '0', y: 0, width: 1, height: 1 },
      { x: 0, y: 0, width: Number.NaN, height: 1 },
    ]) expect(isImageCrop(value)).toBe(false);
  });

  it('compares regions and applies them only to objects with a size', () => {
    const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.4 };
    expect(isFullCrop({ x: 0, y: 0, width: 1, height: 1 })).toBe(true);
    expect(isFullCrop(crop)).toBe(false);
    expect(sameCrop(crop, { ...crop, x: 0.10004 })).toBe(true);
    expect(sameCrop(crop, { ...crop, x: 0.1002 })).toBe(false);
    expect(sameCrop(undefined, undefined)).toBe(true);
    expect(sameCrop(crop, undefined)).toBe(false);
    expect(effectiveCrop({ size: { width: 10, height: 10 }, crop })).toBe(crop);
    expect(effectiveCrop({ crop })).toBeUndefined();
    expect(effectiveCrop({ size: { width: 10, height: 10 }, crop: { ...crop, width: 2 } })).toBeUndefined();
  });
});

describe('crop field in layout files', () => {
  let root: string;
  const layoutPath = () => path.join(root, 'slides/intro.layout.json');
  const revision = async () => (await readProject(root)).slides[0]!.revision;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-crop-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), `${JSON.stringify({
      version: 1, title: 'Crop', width: 1920, height: 1080, slides: [{ id: 'intro', title: 'Intro' }],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/intro.mdx'), '# Intro\n\n<Image id="photo" src="../assets/photo.png" alt="" />\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('validates the crop and writes it after the geometry, with its keys in order', async () => {
    await saveLayout(root, {
      id: 'intro',
      revision: await revision(),
      layout: {
        version: 1,
        objects: {
          photo: {
            style: { borderRadius: 18 },
            crop: { height: 0.5, width: 0.4, y: 0.25, x: 0.1, extra: 1 },
            zIndex: 3,
            size: { width: 400, height: 300 },
            position: { x: 10, y: 20 },
          },
        },
      } as never,
    });
    const expected = {
      position: { x: 10, y: 20 },
      size: { width: 400, height: 300 },
      zIndex: 3,
      crop: { x: 0.1, y: 0.25, width: 0.4, height: 0.5 },
      style: { borderRadius: 18 },
    };
    expect(await readFile(layoutPath(), 'utf8')).toBe(`${JSON.stringify({ version: 1, objects: { photo: expected } }, null, 2)}\n`);
    expect((await readProject(root)).slides[0]!.layout.objects.photo).toEqual(expected);

    for (const crop of [{ x: 0.7, y: 0, width: 0.5, height: 1 }, { x: 0, y: 0, width: 0, height: 1 }, { x: 0, y: 0, width: 1 }, 'all']) {
      await expect(saveLayout(root, { id: 'intro', revision: await revision(), layout: { version: 1, objects: { photo: { crop } } } as never }))
        .rejects.toBeInstanceOf(ProjectStoreError);
    }
  });

  it('reports an invalid crop in a layout file written by hand', async () => {
    await writeFile(layoutPath(), JSON.stringify({ version: 1, objects: { photo: { crop: { x: 0.5, y: 0, width: 0.6, height: 1 } } } }));
    await expect(readProject(root)).rejects.toThrow(/invalid crop/);
  });

  it('keeps the crop when the slide size changes, because it is relative to the image', async () => {
    const crop = { x: 0.1, y: 0.25, width: 0.4, height: 0.5 };
    const object = { position: { x: 100, y: 80 }, size: { width: 400, height: 300 }, crop };
    const converted = convertLayout({ version: 1, objects: { photo: object } },
      canvasTransform({ width: 1920, height: 1080 }, { width: 1440, height: 1080 }, 'scale'));
    expect(converted.objects.photo).toEqual({ position: { x: 75, y: 195 }, size: { width: 300, height: 225 }, crop });

    await writeFile(layoutPath(), `${JSON.stringify({ version: 1, objects: { photo: object } }, null, 2)}\n`);
    const project = await readProject(root);
    await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080, policy: 'scale' });
    expect(JSON.parse(await readFile(layoutPath(), 'utf8')).objects.photo).toEqual(converted.objects.photo);
  });
});
