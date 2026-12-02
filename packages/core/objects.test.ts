import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendSource, prepareSnippet, removeObjectSource } from './objects.js';
import {
  deleteSlide,
  deleteSlideObjects,
  insertSlideObject,
  moveSlide,
  readProject,
  readSlideObject,
  restoreSlide,
  restoreSlideContent,
  RevisionConflictError,
  saveImageAsset,
  saveObjectAttribute,
} from './project.js';

describe('object source edits', () => {
  it('appends a block after the content and keeps the trailing whitespace', () => {
    expect(appendSource('# Title\n', '<Text id="a">A</Text>')).toBe('# Title\n\n<Text id="a">A</Text>\n');
    expect(appendSource('# Title\r\n\r\n', '<Text id="a">A</Text>')).toBe('# Title\r\n\r\n<Text id="a">A</Text>\r\n\r\n');
    expect(appendSource('', '<Shape id="s" />')).toBe('<Shape id="s" />\n');
  });

  it('removes a JSX object with its line and one surrounding blank line', () => {
    const source = '{/* keep */}\n<Text id="a">A</Text>\n\n<Text id="b">B</Text>\n\nTail\n';
    expect(removeObjectSource(source, 'b', 'slide', 'mdx')).toBe('{/* keep */}\n<Text id="a">A</Text>\n\nTail\n');
    expect(removeObjectSource(source, 'a', 'slide', 'mdx')).toBe('{/* keep */}\n\n<Text id="b">B</Text>\n\nTail\n');
  });

  it('removes an anchored Markdown block with its anchor', () => {
    const source = '# Title\n\n{/* mekurist:object md-block-0123456789abcdef01234567 */}\n\nMoved text\n\nLast\n';
    expect(removeObjectSource(source, 'md-block-0123456789abcdef01234567', 'slide', 'mdx')).toBe('# Title\n\nLast\n');
  });

  it('accepts one copied object or plain Markdown and renames the object ID', () => {
    const copied = prepareSnippet('<Text id="title" style={{ color: "red" }}>Hello</Text>');
    expect(copied.id).toBe('title');
    expect(copied.rename('title-2')).toBe('<Text id="title-2" style={{ color: "red" }}>Hello</Text>');
    expect(prepareSnippet('Some **Markdown**').id).toBeUndefined();
    expect(() => prepareSnippet('<Text id="a">A</Text>\n\n<Text id="b">B</Text>')).toThrow(/one object/);
    expect(() => prepareSnippet('import X from "x"\n\n<X id="a" />')).toThrow(/imports/);
  });
});

describe('object and slide operations', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-objects-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), `${JSON.stringify({
      version: 1,
      title: 'Sample',
      width: 1280,
      height: 720,
      slides: [{ id: 'intro', title: 'Intro' }, { id: 'notes', title: 'Notes' }, { id: 'end', title: 'End' }],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/intro.mdx'), '# Intro\n\n{/* authored */}\n<Text id="text">Hello</Text>\n');
    await writeFile(path.join(root, 'slides/notes.md'), '# Notes\n\nPlain paragraph.\n');
    await writeFile(path.join(root, 'slides/end.mdx'), '# End\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const revision = async (id: string) => (await readProject(root)).slides.find((slide) => slide.id === id)!.revision;

  it('inserts standard components with unique IDs and layout entries', async () => {
    const { objectId, project } = await insertSlideObject(root, {
      id: 'intro',
      revision: await revision('intro'),
      kind: 'text',
      layout: { position: { x: 10, y: 20 }, size: { width: 300, height: 60 }, style: { fontSize: 40 } },
    });
    expect(objectId).toBe('text-2');
    expect(await readFile(path.join(root, 'slides/intro.mdx'), 'utf8'))
      .toBe('# Intro\n\n{/* authored */}\n<Text id="text">Hello</Text>\n\n<Text id="text-2">Text</Text>\n');
    expect(project.slides[0].layout.objects['text-2']).toEqual({
      position: { x: 10, y: 20 }, size: { width: 300, height: 60 }, style: { fontSize: 40 },
    });

    const shape = await insertSlideObject(root, { id: 'intro', revision: await revision('intro'), kind: 'ellipse' });
    expect(shape.objectId).toBe('shape');
    expect(await readFile(path.join(root, 'slides/intro.mdx'), 'utf8')).toContain('<Shape id="shape" shape="ellipse" />');
    await expect(insertSlideObject(root, { id: 'intro', revision: 'stale', kind: 'text' })).rejects.toBeInstanceOf(RevisionConflictError);
  });

  it('inserts lines and arrows with their layout geometry and stroke styles', async () => {
    const layout = { position: { x: 400, y: 348 }, size: { width: 480, height: 24 }, style: { color: '#36597d', '--line-width': 4 } };
    const line = await insertSlideObject(root, { id: 'end', revision: await revision('end'), kind: 'line', layout });
    const arrow = await insertSlideObject(root, { id: 'end', revision: await revision('end'), kind: 'arrow', layout });
    const second = await insertSlideObject(root, { id: 'end', revision: await revision('end'), kind: 'arrow' });
    expect([line.objectId, arrow.objectId, second.objectId]).toEqual(['line', 'arrow', 'arrow-2']);
    expect(await readFile(path.join(root, 'slides/end.mdx'), 'utf8'))
      .toBe('# End\n\n<Line id="line" />\n\n<Arrow id="arrow" />\n\n<Arrow id="arrow-2" />\n');
    expect(second.project.slides[2].layout.objects).toEqual({ line: layout, arrow: layout, 'arrow-2': {} });
    await expect(insertSlideObject(root, { id: 'end', revision: await revision('end'), kind: 'polygon' as never })).rejects.toThrow(/Unsupported/);
  });

  it('changes a literal component prop without touching the rest of the source', async () => {
    await writeFile(path.join(root, 'slides/end.mdx'), '# End\n\n{/* note */}\n<Arrow id="arrow" />\n');
    let project = await saveObjectAttribute(root, { id: 'end', revision: await revision('end'), objectId: 'arrow', name: 'head', value: 'both' });
    expect(project.slides[2].source).toBe('# End\n\n{/* note */}\n<Arrow id="arrow" head="both" />\n');
    project = await saveObjectAttribute(root, { id: 'end', revision: await revision('end'), objectId: 'arrow', name: 'head', value: null });
    expect(await readFile(path.join(root, 'slides/end.mdx'), 'utf8')).toBe('# End\n\n{/* note */}\n<Arrow id="arrow" />\n');
    await expect(saveObjectAttribute(root, { id: 'end', revision: 'stale', objectId: 'arrow', name: 'head', value: 'end' }))
      .rejects.toBeInstanceOf(RevisionConflictError);
    await expect(saveObjectAttribute(root, { id: 'notes', revision: await revision('notes'), objectId: 'x', name: 'head', value: 'end' }))
      .rejects.toThrow(/MDX/);
    await writeFile(path.join(root, 'slides/end.mdx'), '<Arrow id="arrow" head={choice} />\n');
    await expect(saveObjectAttribute(root, { id: 'end', revision: await revision('end'), objectId: 'arrow', name: 'head', value: 'end' }))
      .rejects.toThrow(/expression/);
    expect(project.slides[2].layout.objects).toEqual({});
  });

  it('changes a component prop inside a single-file presentation', async () => {
    await rm(path.join(root, 'presentation.json'));
    await writeFile(path.join(root, 'presentation.mdx'), '---\ntitle: One file\n---\n\n# First\n\n<Line id="line" />\n\n# Second\n\nTwo\n');
    const project = await saveObjectAttribute(root, {
      id: 'first', revision: (await readProject(root)).slides[0].revision, objectId: 'line', name: 'head', value: 'start',
    });
    expect(project.slides[0].source).toContain('<Line id="line" head="start" />');
    const file = await readFile(path.join(root, 'presentation.mdx'), 'utf8');
    expect(file).toContain('{/* mekurist:slide id="first" */}\n\n# First\n\n<Line id="line" head="start" />\n\n# Second\n\nTwo\n');
  });

  it('converts a Markdown slide to MDX when an object is added', async () => {
    const { project } = await insertSlideObject(root, { id: 'notes', revision: await revision('notes'), kind: 'rectangle' });
    expect(project.slides[1]).toMatchObject({ format: 'mdx', editableMarkdown: true });
    expect(await readFile(path.join(root, 'slides/notes.mdx'), 'utf8')).toBe('# Notes\n\nPlain paragraph.\n\n<Shape id="shape" />\n');
    await expect(readFile(path.join(root, 'slides/notes.md'), 'utf8')).rejects.toThrow();
  });

  it('refuses to convert Markdown that MDX would read differently', async () => {
    await writeFile(path.join(root, 'slides/notes.md'), '# Notes\n\n<div>raw</div>\n');
    await expect(insertSlideObject(root, { id: 'notes', revision: await revision('notes'), kind: 'text' })).rejects.toThrow(/raw HTML/);
    expect(await readFile(path.join(root, 'slides/notes.md'), 'utf8')).toBe('# Notes\n\n<div>raw</div>\n');
  });

  it('stores images under public/assets and references them from the slide', async () => {
    const data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const first = await saveImageAsset(root, { name: 'My Photo.svg', data });
    expect(first.path).toBe('assets/images/My-Photo.svg');
    expect(await saveImageAsset(root, { name: 'My Photo.svg', data })).toEqual(first);
    expect((await saveImageAsset(root, { name: 'My Photo.svg', data: Buffer.from('<svg/>') })).path).toBe('assets/images/My-Photo-2.svg');
    await expect(saveImageAsset(root, { name: 'run.html', data })).rejects.toThrow(/image/);

    await insertSlideObject(root, { id: 'end', revision: await revision('end'), kind: 'image', asset: first.path, alt: 'A "photo"' });
    expect(await readFile(path.join(root, 'slides/end.mdx'), 'utf8')).toContain('<Image id="image" src="../assets/images/My-Photo.svg" alt="A photo" />');
    await expect(insertSlideObject(root, { id: 'end', revision: await revision('end'), kind: 'image', asset: '../secret.png' })).rejects.toThrow();
  });

  it('copies an object to another slide and keeps its ID when it is free', async () => {
    await writeFile(path.join(root, 'slides/intro.layout.json'), JSON.stringify({ version: 1, objects: { text: { position: { x: 1, y: 2 } } } }));
    const copied = await readSlideObject(root, { id: 'intro', objectId: 'text' });
    expect(copied).toEqual({ snippet: '<Text id="text">Hello</Text>', layout: { position: { x: 1, y: 2 } } });
    const pasted = await insertSlideObject(root, { id: 'end', revision: await revision('end'), snippet: copied.snippet, layout: copied.layout });
    expect(pasted.objectId).toBe('text');
    const again = await insertSlideObject(root, { id: 'end', revision: await revision('end'), snippet: copied.snippet, layout: copied.layout });
    expect(again.objectId).toBe('text-2');
  });

  it('deletes objects from the source and the layout without touching other content', async () => {
    const { objectId } = await insertSlideObject(root, {
      id: 'intro', revision: await revision('intro'), kind: 'rectangle', layout: { position: { x: 0, y: 0 } },
    });
    const project = await deleteSlideObjects(root, { id: 'intro', revision: await revision('intro'), objectIds: [objectId, 'text'] });
    expect(await readFile(path.join(root, 'slides/intro.mdx'), 'utf8')).toBe('# Intro\n\n{/* authored */}\n');
    expect(project.slides[0].layout.objects).toEqual({});
  });

  it('restores a previous source and layout for undo', async () => {
    const before = (await readProject(root)).slides[1];
    await insertSlideObject(root, { id: 'notes', revision: before.revision, kind: 'text', layout: { position: { x: 5, y: 5 } } });
    const restored = await restoreSlideContent(root, {
      id: 'notes', revision: await revision('notes'), source: before.source, layout: before.layout, format: 'md',
    });
    expect(restored.slides[1]).toMatchObject({ format: 'md', source: before.source, layout: before.layout });
    expect(await readFile(path.join(root, 'slides/notes.md'), 'utf8')).toBe(before.source);
  });

  it('reorders and deletes slides', async () => {
    let project = await moveSlide(root, { id: 'end', toIndex: 0 });
    expect(project.slides.map((slide) => slide.id)).toEqual(['end', 'intro', 'notes']);
    await writeFile(path.join(root, 'slides/notes.layout.json'), JSON.stringify({ version: 1, objects: {} }));
    project = await deleteSlide(root, { id: 'notes', revision: await revision('notes') });
    expect(project.slides.map((slide) => slide.id)).toEqual(['end', 'intro']);
    await expect(readFile(path.join(root, 'slides/notes.md'))).rejects.toThrow();
    await expect(readFile(path.join(root, 'slides/notes.layout.json'))).rejects.toThrow();

    project = await restoreSlide(root, {
      index: 1,
      slide: { id: 'notes', title: 'Notes', source: '# Notes\n\nPlain paragraph.\n', format: 'md', layout: { version: 1, objects: { x: { zIndex: 2 } } } },
    });
    expect(project.slides.map((slide) => slide.id)).toEqual(['end', 'notes', 'intro']);
    expect(await readFile(path.join(root, 'slides/notes.md'), 'utf8')).toBe('# Notes\n\nPlain paragraph.\n');
    expect(project.slides[1].layout.objects).toEqual({ x: { zIndex: 2 } });
    await expect(restoreSlide(root, { index: 0, slide: { id: 'notes', title: 'Again', source: '', layout: { version: 1, objects: {} } } }))
      .rejects.toBeInstanceOf(RevisionConflictError);
  });

  it('reorders and deletes sections of a single-file presentation', async () => {
    await rm(path.join(root, 'presentation.json'));
    await writeFile(path.join(root, 'presentation.mdx'), '---\ntitle: One file\n---\n\n# First\n\nOne\n\n# Second\n\nTwo\n\n# Third\n');
    let project = await moveSlide(root, { id: 'third', toIndex: 0 });
    expect(project.slides.map((slide) => slide.id)).toEqual(['third', 'first', 'second']);
    project = await deleteSlide(root, { id: 'first', revision: project.slides[1].revision });
    expect(project.slides.map((slide) => slide.id)).toEqual(['third', 'second']);
    const source = await readFile(path.join(root, 'presentation.mdx'), 'utf8');
    expect(source.startsWith('---\ntitle: One file\n---\n\n{/* mekurist:slide id="third" */}\n\n# Third\n')).toBe(true);
    expect(source).not.toContain('# First');
    expect(source).toContain('# Second\n\nTwo\n');

    project = await restoreSlide(root, { index: 1, slide: { id: 'first', title: 'First', source: '# First\n\nOne\n', layout: { version: 1, objects: {} } } });
    expect(project.slides.map((slide) => slide.id)).toEqual(['third', 'first', 'second']);
    expect(project.slides[1].source).toContain('# First\n\nOne');
  });
});
