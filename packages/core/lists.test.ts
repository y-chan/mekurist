import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { markdownBlockIds } from './markdown-text.js';
import { insertSlideObject, readProject, readSlideText, restoreSlideContent, saveMarkdownList, saveSlideText } from './project.js';

describe('lists in the project store', () => {
  let root: string;
  const revision = async (id: string) => (await readProject(root)).slides.find((slide) => slide.id === id)!.revision;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-lists-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), `${JSON.stringify({
      version: 1, title: 'Sample', width: 1280, height: 720,
      slides: [{ id: 'notes', title: 'Notes' }, { id: 'parts', title: 'Parts' }],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/notes.md'), '﻿# Notes\r\n\r\nPlain paragraph.\r\n');
    await writeFile(path.join(root, 'slides/parts.mdx'), '# Parts\n\n{/* authored */}\n<Text id="text">Hello</Text>\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('adds a list to a Markdown slide without converting it to MDX, then edits and converts it', async () => {
    const sourcePath = path.join(root, 'slides/notes.md');
    const added = await insertSlideObject(root, { id: 'notes', revision: await revision('notes'), kind: 'list', layout: { position: { x: 1, y: 2 } } });
    expect(await readFile(sourcePath, 'utf8')).toBe('﻿# Notes\r\n\r\nPlain paragraph.\r\n\r\n- Item\r\n');
    expect(added.objectId).toBe(markdownBlockIds(added.project.slides[0].source, 'notes')[2]);
    expect(added.project.slides[0].layout.objects).toEqual({});

    expect((await readSlideText(root, { id: 'notes', objectId: 'markdown:2' })).text).toBe('- Item');
    await saveSlideText(root, { id: 'notes', objectId: 'markdown:2', revision: await revision('notes'), text: '- One\n  - Nested\n- Two' });
    expect(await readFile(sourcePath, 'utf8')).toBe('﻿# Notes\r\n\r\nPlain paragraph.\r\n\r\n- One\r\n  - Nested\r\n- Two\r\n');

    const numbered = await saveMarkdownList(root, { id: 'notes', revision: await revision('notes'), objectId: added.objectId, to: 'numbered' });
    expect(numbered.objectId).toBe(added.objectId);
    expect(await readFile(sourcePath, 'utf8')).toBe('﻿# Notes\r\n\r\nPlain paragraph.\r\n\r\n1. One\r\n   - Nested\r\n2. Two\r\n');

    const paragraph = markdownBlockIds(numbered.project.slides[0].source, 'notes')[1];
    await saveMarkdownList(root, { id: 'notes', revision: await revision('notes'), objectId: paragraph, to: 'bulleted' });
    expect(await readFile(sourcePath, 'utf8')).toContain('\r\n\r\n- Plain paragraph.\r\n\r\n1. One');
    await expect(saveMarkdownList(root, { id: 'notes', revision: 'stale', objectId: paragraph, to: 'numbered' })).rejects.toThrow(/changed on disk/);
  });

  it('moves the layout of later blocks when a list becomes paragraphs in an MDX slide', async () => {
    const sourcePath = path.join(root, 'slides/parts.mdx');
    await writeFile(sourcePath, '# Parts\n\n- one\n- two\n\nAfter\n\n<Text id="text">Hello</Text>\n');
    const before = markdownBlockIds(await readFile(sourcePath, 'utf8'), 'parts', 'mdx');
    await writeFile(path.join(root, 'slides/parts.layout.json'), JSON.stringify({
      version: 1, objects: { [before[2]]: { style: { color: '#ff0000' } }, text: { position: { x: 5, y: 6 } } },
    }));
    const original = (await readProject(root)).slides[1];
    const result = await saveMarkdownList(root, { id: 'parts', revision: original.revision, objectId: before[1], to: 'paragraphs' });
    expect(await readFile(sourcePath, 'utf8')).toBe('# Parts\n\none\n\ntwo\n\nAfter\n\n<Text id="text">Hello</Text>\n');
    const after = markdownBlockIds(result.project.slides[1].source, 'parts', 'mdx');
    expect(result.project.slides[1].layout.objects).toEqual({ [after[3]]: { style: { color: '#ff0000' } }, text: { position: { x: 5, y: 6 } } });

    // Undo restores the source and the layout in one request.
    await restoreSlideContent(root, { id: 'parts', revision: await revision('parts'), source: original.source, layout: original.layout });
    expect((await readProject(root)).slides[1]).toMatchObject({ source: original.source, layout: original.layout });
  });

  it('adds, edits and converts a list inside a single-file presentation', async () => {
    await rm(path.join(root, 'presentation.json'));
    const mdxPath = path.join(root, 'presentation.mdx');
    await writeFile(mdxPath, '---\ntitle: One file\n---\n\n# First\n\nIntro\n\n# Second\n\nTwo\n');
    const added = await insertSlideObject(root, { id: 'first', revision: await revision('first'), kind: 'list' });
    expect(await readFile(mdxPath, 'utf8'))
      .toBe('---\ntitle: One file\n---\n\n{/* mekurist:slide id="first" */}\n\n# First\n\nIntro\n\n- Item\n\n# Second\n\nTwo\n');
    await saveSlideText(root, { id: 'first', objectId: 'markdown:2', revision: await revision('first'), text: '- Item\n- {1 + 1} more' });
    await saveMarkdownList(root, { id: 'first', revision: await revision('first'), objectId: added.objectId, to: 'numbered' });
    expect(await readFile(mdxPath, 'utf8')).toContain('# First\n\nIntro\n\n1. Item\n2. {1 + 1} more\n\n# Second\n\nTwo\n');
  });

  it('refuses lists inside MDX components and headings', async () => {
    const heading = markdownBlockIds('# Parts\n', 'parts', 'mdx')[0];
    await expect(saveMarkdownList(root, { id: 'parts', revision: await revision('parts'), objectId: heading, to: 'bulleted' }))
      .rejects.toThrow(/paragraph or list/);
    await expect(saveMarkdownList(root, { id: 'parts', revision: await revision('parts'), objectId: 'text', to: 'bulleted' }))
      .rejects.toThrow(/not found/);
  });
});
