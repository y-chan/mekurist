import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('switches work tabs and runs commands from the Edit and Slide bars', async ({ page, workspace }) => {
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const manifestPath = path.join(workspace.root, 'presentation.json');
  const manifest = async () => JSON.parse(await readFile(manifestPath, 'utf8'));
  const slideIds = async () => (await manifest()).slides.map((slide: { id: string }) => slide.id);
  const layoutObjects = async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects;
  const original = await slideIds();
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const canvas = stage.locator('.slide-canvas');
  await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');

  const tabs = page.getByRole('tablist', { name: 'Commands' });
  const editTab = tabs.getByRole('tab', { name: 'Edit', exact: true });
  const slideTab = tabs.getByRole('tab', { name: 'Slide', exact: true });
  const editBar = page.getByRole('toolbar', { name: 'Edit commands' });
  const slideBar = page.getByRole('toolbar', { name: 'Slide commands' });
  await expect(editTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Edit' })).toBeVisible();
  await expect(editBar).toBeVisible();
  await expect(slideBar).toBeHidden();

  // Object commands wait for a selection.
  for (const name of ['Cut', 'Copy', 'Duplicate', 'Delete', 'Group', 'Lock', 'Arrange', 'Align']) {
    await expect(editBar.getByRole('button', { name, exact: true })).toBeDisabled();
  }
  await expect(editBar.getByRole('button', { name: 'Copy', exact: true })).toHaveAttribute('title', /^Copy \((⌘|Ctrl\+)C\)$/);
  await expect(editBar.getByRole('button', { name: 'Rectangle' })).toHaveAttribute('aria-keyshortcuts', 'R');

  // Insert a shape from the bar, duplicate it, then undo the duplicate.
  await editBar.getByRole('button', { name: 'Rectangle' }).click();
  const shape = stage.locator('[data-object-id="shape"]');
  await expect(shape).toBeVisible();
  await expect.poll(() => readFile(sourcePath, 'utf8')).toContain('id="shape"');
  await expect(editBar.getByRole('button', { name: 'Copy', exact: true })).toBeEnabled();
  await expect(editBar.getByRole('button', { name: 'Paste', exact: true })).toBeDisabled();
  await editBar.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(stage.locator('[data-object-id="shape-2"]')).toBeVisible();
  await expect.poll(() => readFile(sourcePath, 'utf8')).toContain('id="shape-2"');
  await expect(editBar.getByRole('button', { name: 'Paste', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(stage.locator('[data-object-id="shape-2"]')).toHaveCount(0);
  await expect.poll(() => readFile(sourcePath, 'utf8')).not.toContain('id="shape-2"');

  // Lock is a toggle; a locked object cannot be deleted.
  await shape.click();
  const lock = editBar.getByRole('button', { name: 'Lock', exact: true });
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await layoutObjects()).shape?.locked).toBe(true);
  await expect(editBar.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await layoutObjects()).shape?.locked).toBeUndefined();

  // Arrange and Align open menus below their buttons.
  const arrange = editBar.getByRole('button', { name: 'Arrange' });
  await arrange.click();
  await expect(arrange).toHaveAttribute('aria-expanded', 'true');
  const menu = page.getByRole('menu', { name: 'Arrange' });
  await menu.getByRole('menuitem', { name: 'Send to back' }).click();
  await expect(menu).toBeHidden();
  await expect(arrange).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await layoutObjects()).shape?.zIndex).toBeLessThan(0);
  const align = editBar.getByRole('button', { name: 'Align' });
  await align.focus();
  await page.keyboard.press('ArrowDown');
  const alignMenu = page.getByRole('menu', { name: 'Align' });
  await expect(alignMenu.getByRole('menuitem', { name: 'Align left edges' })).toBeFocused();
  await expect(alignMenu.getByRole('menuitem', { name: 'Distribute vertically' })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await layoutObjects()).shape?.position?.x).toBe(0);
  await expect(align).toBeFocused();

  // The arrow keys move between the bar's controls and between the tabs.
  await editBar.getByRole('button', { name: 'Cut', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(editBar.getByRole('button', { name: 'Copy', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(align).toBeFocused();
  await editTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(slideTab).toBeFocused();
  await expect(slideTab).toHaveAttribute('aria-selected', 'true');
  await expect(slideBar).toBeVisible();
  await expect(editBar).toBeHidden();
  await page.keyboard.press('ArrowLeft');
  await expect(editTab).toHaveAttribute('aria-selected', 'true');
  await expect(editBar).toBeVisible();
  await slideTab.click();
  await expect(slideBar).toBeVisible();

  // Slide commands: add, duplicate, skip, layout, transition, move and delete.
  await page.keyboard.press('Escape');
  await expect(slideBar.getByRole('button', { name: 'Move slide up' })).toBeDisabled();
  await slideBar.getByRole('button', { name: 'Add slide' }).click();
  await expect.poll(async () => (await slideIds()).length).toBe(original.length + 1);
  const added = (await slideIds())[1];
  await expect(canvas).toHaveAttribute('data-slide-id', added);
  await slideBar.getByRole('button', { name: 'Duplicate slide' }).click();
  await expect.poll(async () => (await slideIds()).length).toBe(original.length + 2);
  const copy = (await slideIds())[2];
  await expect(canvas).toHaveAttribute('data-slide-id', copy);

  const skip = slideBar.getByRole('button', { name: 'Skip slide' });
  await skip.click();
  await expect(skip).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await manifest()).slides[2].skip).toBe(true);
  await expect(page.locator(`#slide-list button[data-slide-id="${copy}"]`)).toHaveClass(/is-skipped/);

  const layout = slideBar.getByRole('combobox', { name: 'Layout' });
  await layout.selectOption('title');
  await expect(canvas).toHaveAttribute('data-layout', 'title');
  await expect.poll(async () => (await manifest()).slides[2].layout).toBe('title');
  await expect(page.getByLabel('Slide layout')).toHaveValue('title');
  await slideBar.getByRole('combobox', { name: 'Transition' }).selectOption('fade');
  await expect.poll(async () => (await manifest()).slides[2].transition).toBe('fade');

  await slideBar.getByRole('button', { name: 'Move slide up' }).click();
  await expect.poll(async () => (await slideIds())[1]).toBe(copy);
  await slideBar.getByRole('button', { name: 'Delete slide' }).click();
  await expect.poll(async () => (await slideIds()).includes(copy)).toBe(false);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await slideIds())[1]).toBe(copy);

  // Theme brings the presentation settings into view in the Inspector.
  await slideBar.getByRole('button', { name: 'Theme' }).click();
  await expect(page.getByLabel('Theme', { exact: true })).toBeFocused();

  // The left rail still switches between slides and objects.
  const slidesTab = page.getByRole('tab', { name: /^Slides/ });
  const objectsTab = page.getByRole('tab', { name: 'Objects' });
  await objectsTab.click();
  await expect(page.locator('#objects-panel')).toBeVisible();
  await expect(page.locator('#slides-panel')).toBeHidden();
  await objectsTab.press('ArrowLeft');
  await expect(slidesTab).toBeFocused();
  await expect(page.locator('#slides-panel')).toBeVisible();
  await expect(slideTab).toHaveAttribute('aria-selected', 'true');
});
