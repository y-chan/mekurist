import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canvasTransform, convertLayout } from './canvas.js';
import { dropLoneGroups, groupMemberIds, isGroupId, nextGroupId } from './groups.js';
import {
  deleteSlideObjects,
  duplicateSlide,
  insertSlideObject,
  ProjectStoreError,
  readProject,
  readSlideObject,
  resizeCanvas,
  saveLayout,
} from './project.js';

describe('group helpers', () => {
  it('accepts group IDs made of letters, digits and hyphens', () => {
    expect(isGroupId('group-1')).toBe(true);
    expect(isGroupId('Header-2b')).toBe(true);
    for (const value of ['', 'group 1', 'group_1', 'group/1', 'a'.repeat(65), 1, null]) expect(isGroupId(value)).toBe(false);
  });

  it('picks the first unused group ID and lists the members', () => {
    const objects = { a: { group: 'group-1' }, b: { group: 'group-1' }, c: { group: 'group-3' }, d: {} };
    expect(nextGroupId({})).toBe('group-1');
    expect(nextGroupId(objects)).toBe('group-2');
    expect(groupMemberIds(objects, 'group-1')).toEqual(['a', 'b']);
  });

  it('turns the last member of a group into an ordinary object', () => {
    const objects = { a: { group: 'group-1', locked: true as const }, b: { group: 'group-2' }, c: { group: 'group-2' } };
    expect(dropLoneGroups(objects)).toEqual({ a: { locked: true }, b: { group: 'group-2' }, c: { group: 'group-2' } });
    expect(objects.a.group).toBe('group-1');
  });
});

describe('group and lock fields in layout files', () => {
  let root: string;
  const layoutPath = (id: string) => path.join(root, `slides/${id}.layout.json`);
  const revision = async (id = 'intro') => (await readProject(root)).slides.find((slide) => slide.id === id)!.revision;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-groups-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), `${JSON.stringify({
      version: 1, title: 'Groups', width: 1920, height: 1080,
      slides: [{ id: 'intro', title: 'Intro' }, { id: 'end', title: 'End' }],
    }, null, 2)}\n`);
    await writeFile(path.join(root, 'slides/intro.mdx'), '# Intro\n\n<Text id="a">A</Text>\n\n<Text id="b">B</Text>\n\n<Text id="c">C</Text>\n');
    await writeFile(path.join(root, 'slides/end.mdx'), '# End\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('validates the fields and writes them after the other fields', async () => {
    await saveLayout(root, {
      id: 'intro',
      revision: await revision(),
      layout: {
        version: 1,
        objects: {
          b: { locked: false, group: 'group-1', position: { x: 1, y: 2 } },
          a: { locked: true, style: { color: 'red' }, group: 'group-1', zIndex: 2 },
        },
      },
    });
    const expected = {
      a: { zIndex: 2, style: { color: 'red' }, group: 'group-1', locked: true },
      b: { position: { x: 1, y: 2 }, group: 'group-1' },
    };
    expect(await readFile(layoutPath('intro'), 'utf8')).toBe(`${JSON.stringify({ version: 1, objects: expected }, null, 2)}\n`);
    expect((await readProject(root)).slides[0]!.layout.objects).toEqual(expected);

    for (const object of [{ group: 'group 1' }, { group: 3 }, { locked: 'yes' }, { locked: 1 }]) {
      await expect(saveLayout(root, { id: 'intro', revision: await revision(), layout: { version: 1, objects: { a: object } } }))
        .rejects.toBeInstanceOf(ProjectStoreError);
    }
  });

  it('keeps the fields when the slide size changes or the slide is duplicated', async () => {
    const objects = {
      a: { position: { x: 100, y: 200 }, size: { width: 400, height: 100 }, group: 'group-1', locked: true as const },
      b: { position: { x: 600, y: 200 }, group: 'group-1' },
    };
    const transform = canvasTransform({ width: 1920, height: 1080 }, { width: 1440, height: 1080 }, 'scale');
    expect(convertLayout({ version: 1, objects }, transform).objects).toEqual({
      a: { position: { x: 75, y: 285 }, size: { width: 300, height: 75 }, group: 'group-1', locked: true },
      b: { position: { x: 450, y: 285 }, group: 'group-1' },
    });

    await saveLayout(root, { id: 'intro', revision: await revision(), layout: { version: 1, objects } });
    const project = await readProject(root);
    await resizeCanvas(root, { settingsRevision: project.settingsRevision, width: 1440, height: 1080 });
    const resized = JSON.parse(await readFile(layoutPath('intro'), 'utf8')).objects;
    expect(resized.a).toMatchObject({ position: { x: 75, y: 285 }, group: 'group-1', locked: true });
    expect(resized.b).toMatchObject({ group: 'group-1' });

    const duplicated = await duplicateSlide(root, { id: 'intro', revision: await revision() });
    expect(await readFile(layoutPath(duplicated.id), 'utf8')).toBe(await readFile(layoutPath('intro'), 'utf8'));
  });

  it('pastes a copy outside the group and unlocked, and ungroups the last member left after a delete', async () => {
    await saveLayout(root, {
      id: 'intro',
      revision: await revision(),
      layout: { version: 1, objects: { a: { position: { x: 1, y: 1 }, group: 'group-1', locked: true }, b: { group: 'group-1' }, c: { group: 'group-2' } } },
    });
    const copied = await readSlideObject(root, { id: 'intro', objectId: 'a' });
    expect(copied.layout).toEqual({ position: { x: 1, y: 1 }, group: 'group-1', locked: true });
    const pasted = await insertSlideObject(root, { id: 'end', revision: await revision('end'), snippet: copied.snippet, layout: copied.layout });
    expect(pasted.project.slides[1]!.layout.objects[pasted.objectId]).toEqual({ position: { x: 1, y: 1 } });

    // A new object may join a group on purpose.
    const added = await insertSlideObject(root, { id: 'intro', revision: await revision(), kind: 'text', layout: { group: 'group-2' } });
    expect(added.project.slides[0]!.layout.objects[added.objectId]).toEqual({ group: 'group-2' });

    const after = await deleteSlideObjects(root, { id: 'intro', revision: await revision(), objectIds: ['b'] });
    expect(after.slides[0]!.layout.objects).toEqual({
      a: { position: { x: 1, y: 1 }, locked: true },
      c: { group: 'group-2' },
      [added.objectId]: { group: 'group-2' },
    });
  });
});
