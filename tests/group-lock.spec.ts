import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixture';

async function center(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function dragBy(page: Page, locator: Locator, dx: number, dy: number) {
  const start = await center(locator);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx / 2, start.y + dy / 2, { steps: 5 });
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 5 });
  await page.mouse.up();
}

type LayoutObjects = Record<string, { position?: { x: number; y: number }; group?: string; locked?: boolean }>;

test('groups objects, moves them together, selects one member and ungroups them', async ({ page, workspace }) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const readObjects = async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects as LayoutObjects;
  const groupsOf = async () => Object.fromEntries(Object.entries(await readObjects()).filter(([, spec]) => spec.group).map(([id, spec]) => [id, spec.group]));
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const series = stage.locator('[data-object-id="series"]');
  const summary = stage.locator('[data-object-id="summary"]');
  const credit = stage.locator('[data-object-id="credit"]');
  const groupBounds = stage.locator('.editor-group-bounds');

  // ⌘G groups the selection.
  await series.click();
  await summary.click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+g');
  await expect.poll(groupsOf).toEqual({ series: 'group-1', summary: 'group-1' });
  await expect(page.locator('#object-kind')).toHaveText('GROUP');

  // Clicking one member selects the group, and dragging it moves both.
  await page.keyboard.press('Escape');
  await series.click();
  await expect(page.locator('#object-name')).toHaveText('2 objects');
  await expect(groupBounds).toHaveCount(1);
  const before = await readObjects();
  await dragBy(page, series, 60, 0);
  await expect.poll(async () => (await readObjects()).series.position!.x).not.toBe(before.series.position!.x);
  const moved = await readObjects();
  const dx = moved.series.position!.x - before.series.position!.x;
  expect(dx).toBeGreaterThan(20);
  expect(moved.summary.position!.x - before.summary.position!.x).toBe(dx);
  expect(moved.summary.position!.y - before.summary.position!.y).toBe(moved.series.position!.y - before.series.position!.y);

  // ⌥-click selects one member, which then moves alone.
  await page.keyboard.press('Escape');
  await summary.click({ modifiers: ['Alt'] });
  await expect(page.locator('#object-id')).toHaveText('summary');
  await expect(groupBounds).toHaveClass(/is-entered/);
  await dragBy(page, summary, 0, 30);
  await expect.poll(async () => (await readObjects()).summary.position!.y).toBeGreaterThan(moved.summary.position!.y + 10);
  expect((await readObjects()).series.position).toEqual(moved.series.position);

  // A double-click enters the group; a second one edits the member's text.
  await credit.click();
  await expect(groupBounds).toHaveCount(0);
  await series.dblclick();
  await expect(page.locator('#object-id')).toHaveText('series');
  const textField = stage.getByRole('textbox', { name: 'Text', exact: true });
  await expect(textField).toHaveCount(0);
  await series.dblclick();
  await expect(textField).toBeFocused();
  await textField.press('Escape');
  await expect(textField).toHaveCount(0);

  // ⇧⌘G ungroups; the members stay selected.
  await credit.click();
  await series.click();
  await expect(page.locator('#object-name')).toHaveText('2 objects');
  await page.keyboard.press('ControlOrMeta+Shift+g');
  await expect.poll(groupsOf).toEqual({});
  await expect(page.locator('#object-name')).toHaveText('2 objects');
  await expect(groupBounds).toHaveCount(0);

  // Undo regroups them and redo ungroups them again.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(groupsOf).toEqual({ series: 'group-1', summary: 'group-1' });
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(groupsOf).toEqual({});

  // The context menu and the Inspector offer the same commands.
  await credit.click();
  await series.click({ modifiers: ['Shift'] });
  await series.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: /^Ungroup/ })).toBeDisabled();
  await menu.getByRole('menuitem', { name: /^Group/ }).click();
  await expect.poll(groupsOf).toEqual({ credit: 'group-1', series: 'group-1' });
  // Grouping a member with another object regroups it and dissolves what is left of its old group.
  await page.keyboard.press('Escape');
  await summary.click();
  await series.click({ modifiers: ['Alt'] });
  await summary.click({ modifiers: ['Shift'] });
  await expect(page.locator('#object-name')).toHaveText('2 objects');
  await page.locator('#group-objects').click();
  await expect.poll(groupsOf).toEqual({ series: 'group-2', summary: 'group-2' });
  await page.locator('#ungroup-objects').click();
  await expect.poll(groupsOf).toEqual({});
});

test('locks objects against moving, resizing and deleting until they are unlocked', async ({ page, workspace }) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const readObjects = async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects as LayoutObjects;
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const headline = stage.locator('[data-object-id="headline"]');
  const original = (await readObjects()).headline.position;

  // ⌘L locks the selection; the overlay and the object list show a lock.
  await headline.click();
  await page.keyboard.press('ControlOrMeta+l');
  await expect.poll(async () => (await readObjects()).headline.locked).toBe(true);
  await expect(stage.locator('.editor-selection-overlay .selection-lock')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resize selected object' })).toBeHidden();
  await page.locator('#objects-tab').click();
  const listItem = page.locator('#object-list [data-list-object-id="headline"]');
  await expect(listItem.getByRole('img', { name: 'Locked' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();

  // A click selects a locked object, but a drag does not move it.
  await page.keyboard.press('Escape');
  await dragBy(page, headline, 80, 40);
  await expect(page.locator('#object-id')).toHaveText('headline');
  await page.keyboard.press('Escape');
  await headline.click();
  await expect(page.locator('#object-id')).toHaveText('headline');
  await expect(stage.locator('.editor-selection-overlay .selection-lock')).toBeVisible();

  // Selected from the object list as well, it still cannot be nudged or deleted.
  await listItem.click();
  await expect(page.locator('#object-id')).toHaveText('headline');
  await expect(page.locator('#position-x')).toBeDisabled();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Delete');
  await expect(page.locator('#toast')).toHaveText('Unlock the object to delete it.');
  await expect(headline).toBeVisible();
  expect(await readFile(sourcePath, 'utf8')).toContain('id="headline"');
  // Wait past the autosave delay before checking that nothing moved.
  await page.waitForTimeout(800);
  expect((await readObjects()).headline.position).toEqual(original);

  // Unlock from the object list's context menu; then the object moves again.
  await listItem.click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: /^Unlock/ }).click();
  await expect.poll(async () => (await readObjects()).headline.locked).toBeUndefined();
  await expect(listItem.getByRole('img', { name: 'Locked' })).toHaveCount(0);
  await dragBy(page, headline, 80, 40);
  await expect.poll(async () => (await readObjects()).headline.position).not.toEqual(original);

  // Undo the move and the unlock; redo the unlock.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await readObjects()).headline.position).toEqual(original);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await readObjects()).headline.locked).toBe(true);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(async () => (await readObjects()).headline.locked).toBeUndefined();

  // The Inspector button locks again, and the canvas context menu unlocks.
  await headline.click();
  await page.locator('#lock-objects').click();
  await expect.poll(async () => (await readObjects()).headline.locked).toBe(true);
  await page.keyboard.press('Escape');
  await headline.click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: /^Unlock/ }).click();
  await expect.poll(async () => (await readObjects()).headline.locked).toBeUndefined();
});
