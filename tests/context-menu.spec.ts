import { expect } from '@playwright/test';
import { test } from './fixture';

test('replaces the browser context menu with editor actions', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const canvas = stage.locator('.slide-canvas');
  const menu = page.getByRole('menu');
  const slides = page.locator('#slide-list button');
  await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');

  // Right-clicking an object selects it and offers object actions.
  const headline = stage.locator('[data-object-id="headline"]');
  await headline.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('aria-label', 'Object actions');
  await expect(page.locator('#object-id')).toHaveText('headline');
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Edit textEnter', /^Cut/, /^Copy/, /^Paste/, 'Duplicate', /^Delete/, /^Group/, /^Ungroup/, /^Lock/, 'Add slide', /^Duplicate slide/,
    /^Move up/, /^Move down/, 'Delete slide', 'Skip slide', 'Present from this slide',
  ]);

  // Arrow keys stay inside the menu instead of switching slides.
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Edit text' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Present from this slide' })).toBeFocused();
  await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(headline).toBeFocused();
  await expect(page.locator('#object-id')).toHaveText('headline');

  await headline.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Edit text' }).click();
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  await expect(field).toBeFocused();

  // Text fields keep the browser menu for clipboard and spelling commands.
  const nativeMenuPrevented = await field.evaluate((element) => !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  expect(nativeMenuPrevented).toBe(false);
  await expect(menu).toBeHidden();
  await field.press('Escape');
  await expect(field).toHaveCount(0);

  // The canvas background clears the selection and offers zoom actions.
  const frame = page.locator('#slide-frame');
  const stageBox = (await page.locator('#stage-area').boundingBox())!;
  await page.mouse.click(stageBox.x + 24, stageBox.y + 24, { button: 'right' });
  await expect(menu).toHaveAttribute('aria-label', 'Canvas actions');
  await expect(page.locator('#object-properties')).toBeHidden();
  const fitWidth = (await frame.boundingBox())!.width;
  await menu.getByRole('menuitem', { name: 'Zoom in' }).click();
  await expect(menu).toBeHidden();
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThan(fitWidth);
  await page.mouse.click(stageBox.x + 24, stageBox.y + 24, { button: 'right' });
  await menu.getByRole('menuitem', { name: 'Fit slide to view' }).click();
  await expect.poll(async () => (await frame.boundingBox())!.width).toBe(fitWidth);

  // A slide card opens slide actions for that slide.
  const previousCount = await slides.count();
  await page.locator('#slide-list button[data-slide-id="turn-the-page"]').click({ button: 'right' });
  await expect(menu).toHaveAttribute('aria-label', 'Slide actions');
  await expect(canvas).toHaveAttribute('data-slide-id', 'turn-the-page');
  await menu.getByRole('menuitem', { name: 'Duplicate slide' }).click();
  await expect(slides).toHaveCount(previousCount + 1);
  await expect(slides.nth(2)).toHaveClass(/is-active/);
  await expect(canvas).not.toHaveAttribute('data-slide-id', 'turn-the-page');

  // Keyboard-opened menus focus their first item. Chromium reports keyboard
  // contextmenu events as pointer events without a pointer type.
  const activeCard = page.locator('#slide-list button.is-active');
  await activeCard.focus();
  await activeCard.evaluate((element) => element.dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: '' })));
  await expect(menu.getByRole('menuitem', { name: 'Add slide' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toBeHidden();

  // Elsewhere in the editor, the menu offers editor-wide actions.
  await page.locator('#project-title').click({ button: 'right' });
  await expect(menu).toHaveAttribute('aria-label', 'Editor actions');
  await menu.getByRole('menuitem', { name: 'Switch to dark theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-editor-theme', 'dark');
  await page.locator('#project-title').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Switch to light theme' })).toBeVisible();
  await page.mouse.click(stageBox.x + 24, stageBox.y + 24);
  await expect(menu).toBeHidden();
});
