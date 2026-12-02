import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSlide, duplicateSlide, readProject, readSlideText, RevisionConflictError, saveLayout, saveSlideText } from './project.js';

describe('project file store', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-core-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), JSON.stringify({
      version: 1,
      title: 'Sample',
      width: 1920,
      height: 1080,
      slides: [{ id: 'intro', title: 'Introduction', transition: 'none' }],
    }, null, 2));
    await writeFile(path.join(root, 'slides/intro.mdx'), '# Introduction\n\n<Callout id="one" />\n');
    await writeFile(path.join(root, 'slides/intro.layout.json'), JSON.stringify({
      version: 1,
      objects: { one: { position: { x: 20, y: 30 }, size: { width: 400, height: 90 } } },
    }, null, 2));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('reads source, layout, format, and a combined content revision', async () => {
    const project = await readProject(root);
    expect(project.title).toBe('Sample');
    expect(project.slides[0]).toMatchObject({
      id: 'intro',
      format: 'mdx',
      source: '# Introduction\n\n<Callout id="one" />\n',
      layout: { objects: { one: { position: { x: 20, y: 30 } } } },
    });
    expect(project.slides[0].revision).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it('saves layout atomically without rewriting Markdown and rejects stale revisions', async () => {
    const before = (await readProject(root)).slides[0];
    const sourcePath = path.join(root, 'slides/intro.mdx');
    const sourceBefore = await readFile(sourcePath, 'utf8');
    const updated = await saveLayout(root, {
      id: before.id,
      revision: before.revision,
      layout: { version: 1, objects: { one: { position: { x: 120, y: 30 } } } },
    });
    expect(await readFile(sourcePath, 'utf8')).toBe(sourceBefore);
    expect(updated.slides[0].layout.objects.one.position).toEqual({ x: 120, y: 30 });
    expect(updated.slides[0].revision).not.toBe(before.revision);

    await writeFile(sourcePath, `${sourceBefore}\nExternal edit\n`);
    await expect(saveLayout(root, {
      id: before.id,
      revision: updated.slides[0].revision,
      layout: { version: 1, objects: {} },
    })).rejects.toBeInstanceOf(RevisionConflictError);
  });

  it('duplicates the original MDX and layout after it and enables Magic Move', async () => {
    const before = (await readProject(root)).slides[0];
    const duplicated = await duplicateSlide(root, { id: before.id, revision: before.revision });
    expect(duplicated.project.slides.map((slide) => slide.id)).toEqual(['intro', duplicated.id]);
    expect(duplicated.project.slides[1]).toMatchObject({
      title: 'Copy of Introduction',
      transition: 'magic-move',
      format: 'mdx',
      source: before.source,
      layout: before.layout,
    });
    expect(await readFile(path.join(root, `slides/${duplicated.id}.mdx`), 'utf8')).toBe(before.source);
    expect(await readFile(path.join(root, `slides/${duplicated.id}.layout.json`), 'utf8'))
      .toBe(await readFile(path.join(root, 'slides/intro.layout.json'), 'utf8'));
  });

  it('creates the first slide in a project without a slides directory', async () => {
    const manifestPath = path.join(root, 'presentation.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, slides: [] }));
    await rm(path.join(root, 'slides'), { recursive: true });

    const { project, id } = await createSlide(root, {});
    expect(project.slides).toEqual([expect.objectContaining({ id, format: 'mdx', editableMarkdown: true, layout: { version: 1, objects: {} } })]);
    expect(await readFile(path.join(root, `slides/${id}.mdx`), 'utf8')).toBe('# Untitled slide\n');
    await expect(createSlide(root, { afterId: 'deleted' })).rejects.toBeInstanceOf(RevisionConflictError);
    expect((await readProject(root)).slides).toEqual(project.slides);
  });

  it('preserves the source BOM, surrounding MDX and layout when editing one text block', async () => {
    const sourcePath = path.join(root, 'slides/intro.mdx');
    const layoutPath = path.join(root, 'slides/intro.layout.json');
    const prefix = '\uFEFF---\r\ntitle: Sample\r\n---\r\n\r\n{/* Keep this */}\r\n\r\n<Text id="one">';
    const suffix = '</Text>\r\n\r\nThe answer is {6 * 7}.\r\n';
    const original = `${prefix}Fish &amp; chips${suffix}`;
    await writeFile(sourcePath, original);
    const layout = await readFile(layoutPath);

    const target = { id: 'intro', objectId: 'one' };
    const before = await readSlideText(root, target);
    expect(before.text).toBe('Fish & chips');
    const noChange = await saveSlideText(root, { ...target, ...before });
    expect(noChange.slides[0].revision).toBe(before.revision);
    expect(await readFile(sourcePath, 'utf8')).toBe(original);

    const text = 'After 🦉';
    const updated = await saveSlideText(root, { ...target, revision: before.revision, text });
    const savedSource = await readFile(sourcePath, 'utf8');
    expect(savedSource.startsWith(prefix)).toBe(true);
    expect(savedSource.endsWith(suffix)).toBe(true);
    expect(await readFile(layoutPath)).toEqual(layout);
    expect(updated.slides[0].revision).not.toBe(before.revision);
    await expect(readSlideText(root, target)).resolves.toEqual({ text, revision: updated.slides[0].revision });
  });

  it('rejects a text save after a concurrent change and keeps the on-disk edit', async () => {
    const sourcePath = path.join(root, 'slides/intro.mdx');
    const target = { id: 'intro', objectId: 'one' };
    await writeFile(sourcePath, '<Text id="one">Before</Text>\n');
    const { revision } = await readSlideText(root, target);
    const externalChange = '<Text id="one">Outside</Text>\n';
    await writeFile(sourcePath, externalChange);

    await expect(saveSlideText(root, { ...target, revision, text: 'From editor' })).rejects.toBeInstanceOf(RevisionConflictError);
    expect(await readFile(sourcePath, 'utf8')).toBe(externalChange);
  });

  it('uses the same revision for concurrent source and layout updates', async () => {
    await writeFile(path.join(root, 'slides/intro.mdx'), '<Text id="one">Before</Text>\n');
    const target = { id: 'intro', objectId: 'one' };
    const { revision } = await readSlideText(root, target);
    const results = await Promise.allSettled([
      saveSlideText(root, { ...target, revision, text: 'After' }),
      saveLayout(root, { id: target.id, revision, layout: { version: 1, objects: {} } }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(RevisionConflictError);
  });

  it('rejects symlinked project files', async () => {
    const outside = path.join(root, 'outside.json');
    await writeFile(outside, '{"version":1,"objects":{}}');
    await rm(path.join(root, 'slides/intro.layout.json'));
    await symlink(outside, path.join(root, 'slides/intro.layout.json'));
    await expect(readProject(root)).rejects.toThrow(/symlinks are not allowed/);
  });
});
