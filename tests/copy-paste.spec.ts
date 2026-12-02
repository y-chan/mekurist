import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

type LayoutObject = { position?: { x: number; y: number }; size?: { width: number; height: number }; group?: string; locked?: boolean };

test('copies, pastes, cuts and duplicates several objects at once', async ({ page, workspace }) => {
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const otherSourcePath = path.join(workspace.root, 'slides/turn-the-page.mdx');
  const otherLayoutPath = path.join(workspace.root, 'slides/turn-the-page.layout.json');
  const readObjects = async (file = layoutPath) => JSON.parse(await readFile(file, 'utf8')).objects as Record<string, LayoutObject>;
  const originalSource = await readFile(sourcePath, 'utf8');
  const originalOtherSource = await readFile(otherSourcePath, 'utf8');
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const object = (id: string) => stage.locator(`[data-object-id="${id}"]`);
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');

  // Group series and summary, then select the group and credit.
  await object('series').click();
  await object('summary').click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+g');
  await expect.poll(async () => (await readObjects()).summary?.group).toBe('group-1');
  await page.keyboard.press('Escape');
  await object('series').click();
  await object('credit').click({ modifiers: ['Shift'] });
  await expect(page.locator('#object-name')).toHaveText('3 objects');
  const original = await readObjects();

  // ⌘C and ⌘V on the same slide: the copies follow in source order, move by one step together
  // and keep the group; the pasted objects are selected.
  await page.keyboard.press('ControlOrMeta+c');
  await expect(page.locator('#toast')).toHaveText('Copied');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.locator('#toast')).toHaveText('3 objects pasted');
  await expect(object('credit-2')).toBeVisible();
  expect(await readFile(sourcePath, 'utf8')).toBe(`${originalSource}\n${[
    '<Text id="series-2">THE OPEN WEB</Text>',
    '<Text id="summary-2">Slides made from Markdown, components, and a little room to move.</Text>',
    '<Text id="credit-2">MEKURIST STUDIO</Text>',
  ].join('\n\n')}\n`);
  const pasted = await readObjects();
  const step = 20; // 1280 / 64
  for (const id of ['series', 'summary', 'credit']) {
    expect(pasted[`${id}-2`].position).toEqual({ x: original[id].position!.x + step, y: original[id].position!.y + step });
    expect(pasted[`${id}-2`].size).toEqual(original[id].size);
  }
  expect([pasted['series-2'].group, pasted['summary-2'].group, pasted['credit-2'].group]).toEqual(['group-2', 'group-2', undefined]);
  await expect(page.locator('#object-name')).toHaveText('3 objects');
  await expect(stage.locator('.editor-group-outline')).toHaveCount(2);

  // One undo removes the whole paste.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#toast')).toHaveText('Undo paste');
  await expect.poll(() => readFile(sourcePath, 'utf8')).toBe(originalSource);
  expect(Object.keys(await readObjects()).sort()).toEqual(Object.keys(original).sort());
  await expect(object('series-2')).toHaveCount(0);

  // Pasting on another slide keeps free IDs, renames taken ones and keeps the positions.
  await page.locator('#slide-list button[data-slide-id="turn-the-page"]').click();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'turn-the-page');
  await object('headline').click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.locator('#toast')).toHaveText('3 objects pasted');
  await expect.poll(() => readFile(otherSourcePath, 'utf8')).toBe(`${originalOtherSource}\n${[
    '<Text id="series-2">THE OPEN WEB</Text>',
    '<Text id="summary-2">Slides made from Markdown, components, and a little room to move.</Text>',
    '<Text id="credit">MEKURIST STUDIO</Text>',
  ].join('\n\n')}\n`);
  // The clipboard remembers the last paste's positions, so the copies land where they were pasted last.
  const other = await readObjects(otherLayoutPath);
  expect(other['series-2']).toMatchObject({ position: pasted['series-2'].position, group: 'group-1' });
  expect(other['summary-2']).toMatchObject({ position: pasted['summary-2'].position, group: 'group-1' });
  expect(other.credit.position).toEqual(pasted['credit-2'].position);
  expect(other.credit.group).toBeUndefined();
  await expect(page.locator('#object-name')).toHaveText('3 objects');

  // Cut leaves locked objects in place and removes the others in one undo step.
  await page.locator('#slide-list button[data-slide-id="introduction"]').click();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  await object('headline').click();
  await page.keyboard.press('ControlOrMeta+l');
  await expect.poll(async () => (await readObjects()).headline.locked).toBe(true);
  await page.keyboard.press('ControlOrMeta+x');
  await expect(page.locator('#toast')).toHaveText('Unlock the object to cut it.');
  await object('paper').click({ modifiers: ['Shift'] });
  await object('credit').click({ modifiers: ['Shift'] });
  await expect(page.locator('#object-name')).toHaveText('3 objects');
  await page.keyboard.press('ControlOrMeta+x');
  await expect(page.locator('#toast')).toHaveText('2 objects cut');
  await expect(object('paper')).toHaveCount(0);
  await expect(object('credit')).toHaveCount(0);
  await expect(object('headline')).toBeVisible();
  const afterCut = await readFile(sourcePath, 'utf8');
  expect(afterCut).not.toContain('id="paper"');
  expect(afterCut).not.toContain('id="credit"');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#toast')).toHaveText('Undo cut');
  await expect.poll(() => readFile(sourcePath, 'utf8')).toBe(originalSource);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('#toast')).toHaveText('Redo cut');
  await expect.poll(() => readFile(sourcePath, 'utf8')).toBe(afterCut);

  // Pasting the cut objects brings them back with their IDs, one step away.
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.locator('#toast')).toHaveText('2 objects pasted');
  await expect(object('paper')).toBeVisible();
  const restored = await readObjects();
  expect(restored.paper.position).toEqual({ x: original.paper.position!.x + step, y: original.paper.position!.y + step });
  expect(restored.credit.position).toEqual({ x: original.credit.position!.x + step, y: original.credit.position!.y + step });
  expect(await readFile(sourcePath, 'utf8')).toMatch(/<Image id="paper" [^\n]*\/>\n\n<Text id="credit">MEKURIST STUDIO<\/Text>\n$/);

  // Duplicate from the context menu copies the whole group.
  await page.keyboard.press('Escape');
  await object('series').click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  await expect(page.locator('#toast')).toHaveText('2 objects pasted');
  await expect(object('summary-2')).toBeVisible();
  const duplicated = await readObjects();
  expect(duplicated['series-2']).toMatchObject({
    position: { x: original.series.position!.x + step, y: original.series.position!.y + step }, group: 'group-2',
  });
  expect(duplicated['summary-2']).toMatchObject({
    position: { x: original.summary.position!.x + step, y: original.summary.position!.y + step }, group: 'group-2',
  });
  await expect(page.locator('#object-name')).toHaveText('2 objects');
});
