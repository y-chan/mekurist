import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('undoes and redoes moves, styles, inserted objects and text edits', async ({ page, workspace }) => {
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const originalSource = await readFile(sourcePath, 'utf8');
  const originalLayout = JSON.parse(await readFile(layoutPath, 'utf8'));
  const readLayout = async () => JSON.parse(await readFile(layoutPath, 'utf8'));
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  await expect(undo).toBeDisabled();

  // A drag is one step.
  const credit = stage.locator('[data-object-id="credit"]');
  const box = (await credit.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y - 40, { steps: 6 });
  await page.mouse.move(box.x + 120, box.y - 90, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await readLayout()).objects.credit.position).not.toEqual(originalLayout.objects.credit.position);
  await expect(undo).toBeEnabled();

  // A burst of Inspector edits is another step.
  await page.getByLabel('Font size', { exact: true }).fill('22');
  await expect.poll(async () => (await readLayout()).objects.credit.style.fontSize).toBe(22);

  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await readLayout()).objects.credit.style.fontSize).toBe(15);
  expect((await readLayout()).objects.credit.position).not.toEqual(originalLayout.objects.credit.position);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(readLayout).toEqual(originalLayout);
  await expect(undo).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await readLayout()).objects.credit.position).not.toEqual(originalLayout.objects.credit.position);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(readLayout).toEqual(originalLayout);

  // Source edits: insert a text box, edit its words, then undo both.
  await page.getByRole('toolbar', { name: 'Insert' }).getByRole('button', { name: 'Text' }).click();
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  await expect(field).toBeFocused();
  await page.keyboard.type('Undo me');
  await field.press('Enter');
  await expect(stage.locator('[data-object-id="text"]')).toHaveText('Undo me');
  await expect(redo).toBeDisabled();
  await page.keyboard.press('Escape');
  await undo.click();
  await expect(stage.locator('[data-object-id="text"]')).toHaveText('Text');
  await undo.click();
  await expect(stage.locator('[data-object-id="text"]')).toHaveCount(0);
  expect(await readFile(sourcePath, 'utf8')).toBe(originalSource);
  expect(await readLayout()).toEqual(originalLayout);
  await redo.click();
  await redo.click();
  await expect(stage.locator('[data-object-id="text"]')).toHaveText('Undo me');
  expect(await readFile(sourcePath, 'utf8')).toContain('<Text id="text">Undo me</Text>');

  // Deleting can be undone too, on a Markdown slide that became MDX.
  await page.locator('#slide-list button[data-slide-id="workflow"]').click();
  await page.getByRole('toolbar', { name: 'Insert' }).getByRole('button', { name: 'Ellipse' }).click();
  await expect(stage.locator('[data-object-id="shape"]')).toBeVisible();
  await page.keyboard.press('Delete');
  await expect(stage.locator('[data-object-id="shape"]')).toHaveCount(0);
  await undo.click();
  await expect(stage.locator('[data-object-id="shape"]')).toBeVisible();
  await undo.click();
  await expect(stage.locator('[data-object-id="shape"]')).toHaveCount(0);
  await expect.poll(() => readFile(path.join(workspace.root, 'slides/workflow.md'), 'utf8')).toContain('# One project, two ways');
  await expect(readFile(path.join(workspace.root, 'slides/workflow.mdx'))).rejects.toThrow();

  // Undo returns to the slide where the step happened.
  await undo.click();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  await expect(stage.locator('[data-object-id="text"]')).toHaveText('Text');
});
