import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canvasTransform, convertLayout } from './canvas.js';
import { ProjectStoreError, readProject, saveLayout } from './project.js';
import { isVerticalAlign, verticalAlignContent } from '../sdk/vertical-align.js';

describe('vertical alignment values', () => {
  it('accepts top, middle and bottom and maps them to align-content', () => {
    for (const value of ['top', 'middle', 'bottom']) expect(isVerticalAlign(value)).toBe(true);
    for (const value of ['center', 'Top', '', 1, null, undefined, {}]) expect(isVerticalAlign(value)).toBe(false);
    expect(verticalAlignContent('top')).toBeUndefined();
    expect(verticalAlignContent('middle')).toBe('center');
    expect(verticalAlignContent('bottom')).toBe('end');
    expect(verticalAlignContent('center')).toBeUndefined();
  });
});

describe('verticalAlign field in layout files', () => {
  let root: string;
  const layoutPath = () => path.join(root, 'slides/intro.layout.json');
  const revision = async () => (await readProject(root)).slides[0]!.revision;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-vertical-align-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), `${JSON.stringify({
      version: 1, title: 'Align', width: 1920, height: 1080, slides: [{ id: 'intro', title: 'Intro' }],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/intro.mdx'), '<Text id="summary">Hello</Text>\n\n<Text id="title">Title</Text>\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes verticalAlign after the geometry and before style, and drops the default', async () => {
    await saveLayout(root, {
      id: 'intro',
      revision: await revision(),
      layout: {
        version: 1,
        objects: {
          summary: { style: { fontSize: 30 }, verticalAlign: 'bottom', size: { width: 400, height: 300 }, position: { x: 10, y: 20 } },
          title: { verticalAlign: 'top', position: { x: 0, y: 0 } },
        },
      } as never,
    });
    const expected = {
      summary: { position: { x: 10, y: 20 }, size: { width: 400, height: 300 }, verticalAlign: 'bottom', style: { fontSize: 30 } },
      title: { position: { x: 0, y: 0 } },
    };
    expect(await readFile(layoutPath(), 'utf8')).toBe(`${JSON.stringify({ version: 1, objects: expected }, null, 2)}\n`);
    expect((await readProject(root)).slides[0]!.layout.objects).toEqual(expected);

    for (const verticalAlign of ['center', 'Middle', 1, null, true]) {
      await expect(saveLayout(root, { id: 'intro', revision: await revision(), layout: { version: 1, objects: { summary: { verticalAlign } } } as never }))
        .rejects.toBeInstanceOf(ProjectStoreError);
    }
  });

  it('reports an invalid value in a layout file written by hand', async () => {
    await writeFile(layoutPath(), JSON.stringify({ version: 1, objects: { summary: { verticalAlign: 'center' } } }));
    await expect(readProject(root)).rejects.toThrow(/invalid verticalAlign/);
  });

  it('keeps verticalAlign when the slide size changes', () => {
    const object = { position: { x: 100, y: 80 }, size: { width: 400, height: 300 }, verticalAlign: 'middle' as const };
    const converted = convertLayout({ version: 1, objects: { summary: object } },
      canvasTransform({ width: 1920, height: 1080 }, { width: 1440, height: 1080 }, 'scale'));
    expect(converted.objects.summary!.verticalAlign).toBe('middle');
  });
});
