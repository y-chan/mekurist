import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepWholeGroups, regroupPasted } from './groups.js';
import { markdownBlockIds } from './markdown-text.js';
import { orderedObjectIds, readObjectSources } from './objects.js';
import {
  insertSlideObjects,
  MAX_BATCH_OBJECTS,
  readProject,
  readSlideObjects,
  restoreSlideContent,
  RevisionConflictError,
} from './project.js';

/** The ID of the Markdown block whose source is `text`. */
function blockWithText(source: string, slideId: string, text: string): string {
  const ids = markdownBlockIds(source, slideId, 'mdx');
  const id = ids.find((candidate) => readObjectSources(source, [candidate], slideId, 'mdx')[0].snippet.replace(/^#+ /u, '') === text);
  if (!id) throw new Error(`No block reads "${text}".`);
  return id;
}

describe('batch copy helpers', () => {
  it('reads several objects in source order and skips objects inside another one', () => {
    const source = '# Title\n\n<Text id="b">B</Text>\n\nA paragraph.\n\n<Box id="outer">\n  <Text id="inner">I</Text>\n</Box>\n\n<Text id="a">A</Text>\n';
    const paragraph = blockWithText(source, 'slide', 'A paragraph.');
    const read = readObjectSources(source, ['a', 'inner', paragraph, 'outer', 'b', 'a'], 'slide', 'mdx');
    expect(read.map((object) => object.id)).toEqual(['b', paragraph, 'outer', 'a']);
    expect(read.map((object) => object.snippet)).toEqual([
      '<Text id="b">B</Text>', 'A paragraph.', '<Box id="outer">\n  <Text id="inner">I</Text>\n</Box>', '<Text id="a">A</Text>',
    ]);
    expect(() => readObjectSources(source, ['a', 'missing'], 'slide', 'mdx')).toThrow(/"missing" was not found/);
    // The paragraphs MDX wraps around one-line elements are not listed.
    expect(orderedObjectIds(source, 'slide', 'mdx')).toEqual([blockWithText(source, 'slide', 'Title'), 'b', paragraph, 'outer', 'inner', 'a']);
  });

  it('keeps only whole groups when copying and gives pasted groups fresh IDs', () => {
    const objects = { a: { group: 'g' }, b: { group: 'g' }, c: { group: 'h' }, d: { group: 'h' }, gone: { group: 'g' } };
    const copied = keepWholeGroups({ a: objects.a, b: objects.b, c: objects.c }, objects, (id) => id !== 'gone');
    expect(copied).toEqual({ a: { group: 'g' }, b: { group: 'g' }, c: {} });
    expect(keepWholeGroups({ a: objects.a, b: objects.b }, objects)).toEqual({ a: {}, b: {} });

    const pasted = regroupPasted(
      { x: { group: 'g', zIndex: 1 }, y: { group: 'g' }, z: { group: 'h' }, p: { group: 'k' }, q: { group: 'k' } },
      { old: { group: 'group-1' }, other: { group: 'group-3' } },
    );
    expect(pasted).toEqual({ x: { zIndex: 1, group: 'group-2' }, y: { group: 'group-2' }, z: {}, p: { group: 'group-4' }, q: { group: 'group-4' } });
  });
});

describe('batch copy and paste', () => {
  let root: string;
  const introSource = '# Intro\n\n<Text id="a">A</Text>\n\n<Shape id="b" />\n\n<Text id="c">C</Text>\n\nA paragraph.\n\n<Shape id="x" />\n';
  const introLayout = {
    version: 1,
    objects: {
      a: { position: { x: 10, y: 10 }, group: 'group-1' },
      b: { position: { x: 20, y: 20 }, size: { width: 50, height: 40 }, group: 'group-1', locked: true },
      c: { position: { x: 30, y: 30 }, group: 'group-2' },
      x: { position: { x: 40, y: 40 }, group: 'group-2' },
    },
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-batch-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), `${JSON.stringify({
      version: 1,
      title: 'Sample',
      width: 1280,
      height: 720,
      slides: [{ id: 'intro', title: 'Intro' }, { id: 'notes', title: 'Notes' }, { id: 'end', title: 'End' }],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/intro.mdx'), introSource);
    await writeFile(path.join(root, 'slides/intro.layout.json'), JSON.stringify(introLayout));
    await writeFile(path.join(root, 'slides/notes.md'), '# Notes\n\nPlain paragraph.\n');
    await writeFile(path.join(root, 'slides/end.mdx'), '# End\n\n<Text id="a">Taken</Text>\n');
    await writeFile(path.join(root, 'slides/end.layout.json'), JSON.stringify({ version: 1, objects: { a: { group: 'group-1' } } }));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const slide = async (id: string) => (await readProject(root)).slides.find((candidate) => candidate.id === id)!;
  const paragraphId = () => blockWithText(introSource, 'intro', 'A paragraph.');

  it('copies objects in source order with whole groups only', async () => {
    const { objects } = await readSlideObjects(root, { id: 'intro', objectIds: ['c', paragraphId(), 'b', 'a'] });
    expect(objects).toEqual([
      { objectId: 'a', snippet: '<Text id="a">A</Text>', layout: { position: { x: 10, y: 10 }, group: 'group-1' } },
      { objectId: 'b', snippet: '<Shape id="b" />', layout: { position: { x: 20, y: 20 }, size: { width: 50, height: 40 }, group: 'group-1', locked: true } },
      // x stays behind, so c loses its group.
      { objectId: 'c', snippet: '<Text id="c">C</Text>', layout: { position: { x: 30, y: 30 } } },
      { objectId: paragraphId(), snippet: 'A paragraph.' },
    ]);
  });

  it('pastes a batch into an MDX slide in one write, renaming taken IDs and regrouping whole groups', async () => {
    const { objects } = await readSlideObjects(root, { id: 'intro', objectIds: ['a', 'b', 'c', paragraphId()] });
    const before = await slide('end');
    const pasted = await insertSlideObjects(root, { id: 'end', revision: before.revision, objects });
    const source = await readFile(path.join(root, 'slides/end.mdx'), 'utf8');
    expect(source).toBe('# End\n\n<Text id="a">Taken</Text>\n\n<Text id="a-2">A</Text>\n\n<Shape id="b" />\n\n<Text id="c">C</Text>\n\nA paragraph.\n');
    const after = pasted.project.slides[2];
    expect(after.layout.objects).toEqual({
      a: { group: 'group-1' },
      'a-2': { position: { x: 10, y: 10 }, group: 'group-2' },
      b: { position: { x: 20, y: 20 }, size: { width: 50, height: 40 }, group: 'group-2' },
      c: { position: { x: 30, y: 30 } },
    });
    expect(pasted.objectIds).toEqual(['a-2', 'b', 'c', blockWithText(source, 'end', 'A paragraph.')]);

    // One revision: the old one is stale, and restoring the snapshot taken before undoes the whole paste.
    await expect(insertSlideObjects(root, { id: 'end', revision: before.revision, objects })).rejects.toBeInstanceOf(RevisionConflictError);
    await restoreSlideContent(root, { id: 'end', revision: after.revision, source: before.source, layout: before.layout });
    expect(await readFile(path.join(root, 'slides/end.mdx'), 'utf8')).toBe(before.source);
    expect((await slide('end')).layout).toEqual(before.layout);
  });

  it('keeps IDs unique within the batch and on the same slide', async () => {
    const twins = [
      { snippet: '<Text id="dup">One</Text>', layout: { group: 'g' } },
      { snippet: '<Text id="dup">Two</Text>', layout: { group: 'g' } },
    ];
    const first = await insertSlideObjects(root, { id: 'end', revision: (await slide('end')).revision, objects: twins });
    expect(first.objectIds).toEqual(['dup', 'dup-2']);
    expect(first.project.slides[2].layout.objects).toMatchObject({ dup: { group: 'group-2' }, 'dup-2': { group: 'group-2' } });

    const { objects } = await readSlideObjects(root, { id: 'intro', objectIds: ['a', 'b'] });
    const again = await insertSlideObjects(root, { id: 'intro', revision: (await slide('intro')).revision, objects });
    expect(again.objectIds).toEqual(['a-2', 'b-2']);
    expect(again.project.slides[0].layout.objects['a-2']).toEqual({ position: { x: 10, y: 10 }, group: 'group-3' });
    expect(again.project.slides[0].source.endsWith('<Shape id="x" />\n\n<Text id="a-2">A</Text>\n\n<Shape id="b-2" />\n')).toBe(true);
  });

  it('converts a Markdown slide to MDX when it receives a batch', async () => {
    const { objects } = await readSlideObjects(root, { id: 'intro', objectIds: ['a', 'b'] });
    const pasted = await insertSlideObjects(root, { id: 'notes', revision: (await slide('notes')).revision, objects });
    expect(pasted.project.slides[1]).toMatchObject({ format: 'mdx', editableMarkdown: true });
    expect(await readFile(path.join(root, 'slides/notes.mdx'), 'utf8')).toBe('# Notes\n\nPlain paragraph.\n\n<Text id="a">A</Text>\n\n<Shape id="b" />\n');
    await expect(readFile(path.join(root, 'slides/notes.md'), 'utf8')).rejects.toThrow();
    expect(pasted.project.slides[1].layout.objects).toEqual({
      a: { position: { x: 10, y: 10 }, group: 'group-1' },
      b: { position: { x: 20, y: 20 }, size: { width: 50, height: 40 }, group: 'group-1' },
    });
  });

  it('copies and pastes within a single-file presentation', async () => {
    await rm(path.join(root, 'presentation.json'));
    await writeFile(path.join(root, 'presentation.mdx'), '---\ntitle: One file\n---\n\n# First\n\n<Text id="a">A</Text>\n\n<Shape id="b" />\n\n# Second\n\nTwo\n');
    await writeFile(path.join(root, 'slides/first.layout.json'), JSON.stringify({
      version: 1, objects: { a: { position: { x: 1, y: 2 }, group: 'group-1' }, b: { position: { x: 3, y: 4 }, group: 'group-1' } },
    }));
    const { objects } = await readSlideObjects(root, { id: 'first', objectIds: ['b', 'a'] });
    expect(objects.map((object) => object.objectId)).toEqual(['a', 'b']);
    const project = await readProject(root);
    const pasted = await insertSlideObjects(root, { id: 'second', revision: project.slides[1].revision, objects });
    expect(pasted.objectIds).toEqual(['a', 'b']);
    const file = await readFile(path.join(root, 'presentation.mdx'), 'utf8');
    expect(file).toContain('# Second\n\nTwo\n\n<Text id="a">A</Text>\n\n<Shape id="b" />\n');
    expect(file.indexOf('# First')).toBeLessThan(file.indexOf('# Second'));
    expect(pasted.project.slides[1].layout.objects).toEqual({
      a: { position: { x: 1, y: 2 }, group: 'group-1' }, b: { position: { x: 3, y: 4 }, group: 'group-1' },
    });
  });

  it('refuses invalid batches without writing anything', async () => {
    const revision = (await slide('end')).revision;
    const original = await readFile(path.join(root, 'slides/end.mdx'), 'utf8');
    const paste = (objects: unknown) => insertSlideObjects(root, { id: 'end', revision, objects });
    await expect(paste([])).rejects.toThrow(/Choose the objects to paste/);
    await expect(paste('nope')).rejects.toThrow(/Choose the objects to paste/);
    await expect(paste(Array.from({ length: MAX_BATCH_OBJECTS + 1 }, () => ({ snippet: 'Text' })))).rejects.toThrow(/at most 200 objects/);
    await expect(paste([{ snippet: 'x'.repeat(150_000) }, ...Array.from({ length: 7 }, () => ({ snippet: 'y'.repeat(150_000) }))]))
      .rejects.toThrow(/too large to paste/);
    await expect(paste([{ snippet: '<Text id="ok">OK</Text>' }, { snippet: 42 }])).rejects.toThrow(/Object 2 must have a snippet/);
    await expect(paste([{ snippet: '<Text id="ok">OK</Text>' }, { snippet: '<Text id="p">P</Text>\n\n<Text id="q">Q</Text>' }]))
      .rejects.toThrow(/Object 2: Copy one object at a time/);
    await expect(paste([{ snippet: '<Text id="ok">OK</Text>', layout: { position: { x: 'left' } } }])).rejects.toThrow(/invalid position/);
    await expect(insertSlideObjects(root, { id: 'end', revision: 'stale', objects: [{ snippet: 'Text' }] })).rejects.toBeInstanceOf(RevisionConflictError);
    expect(await readFile(path.join(root, 'slides/end.mdx'), 'utf8')).toBe(original);

    await expect(readSlideObjects(root, { id: 'intro', objectIds: [] })).rejects.toThrow(/Choose the objects to copy/);
    await expect(readSlideObjects(root, { id: 'intro', objectIds: Array.from({ length: 201 }, (_, index) => `o${index}`) }))
      .rejects.toThrow(/at most 200 objects/);
    await expect(readSlideObjects(root, { id: 'intro', objectIds: ['a', 'missing'] })).rejects.toThrow(/"missing" was not found/);
    await expect(readSlideObjects(root, { id: 'nowhere', objectIds: ['a'] })).rejects.toThrow(/Slide was not found/);
  });
});
