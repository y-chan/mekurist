import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('reorders, deletes and restores slides from the slide list', async ({ page, workspace }) => {
  const manifestPath = path.join(workspace.root, 'presentation.json');
  const workflowPath = path.join(workspace.root, 'slides/workflow.md');
  const workflowSource = await readFile(workflowPath, 'utf8');
  const order = async () => JSON.parse(await readFile(manifestPath, 'utf8')).slides.map((slide: { id: string }) => slide.id);
  const original = await order();
  const at = (ids: string[], id: string) => ids.indexOf(id);
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const card = (id: string) => page.locator(`#slide-list button[data-slide-id="${id}"]`);
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');

  await card('workflow').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(order).toEqual(['introduction', 'workflow', 'turn-the-page', ...original.slice(3)]);
  await expect(page.locator('#slide-list .slide-card').nth(1)).toHaveAttribute('data-slide-id', 'workflow');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(order).toEqual(original);

  await card('introduction').dragTo(card('workflow'), { targetPosition: { x: 40, y: 150 } });
  await expect.poll(async () => at(await order(), 'introduction')).toBe(2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(order).toEqual(original);

  await card('workflow').click();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'workflow');
  await card('workflow').press('Alt+ArrowDown');
  await expect.poll(async () => at(await order(), 'workflow')).toBe(3);
  await card('workflow').press('Alt+ArrowUp');
  await expect.poll(order).toEqual(original);

  await card('workflow').press('Delete');
  await expect(card('workflow')).toHaveCount(0);
  await expect.poll(order).toEqual(original.filter((id: string) => id !== 'workflow'));
  await expect(readFile(workflowPath)).rejects.toThrow();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', original[3]);

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(card('workflow')).toBeVisible();
  await expect.poll(order).toEqual(original);
  expect(await readFile(workflowPath, 'utf8')).toBe(workflowSource);
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'workflow');

  // Adding a slide can be undone, which deletes it again.
  await page.getByRole('button', { name: 'Add slide', exact: true }).click();
  await expect.poll(async () => (await order()).length).toBe(original.length + 1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(order).toEqual(original);
});
