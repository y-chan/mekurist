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

test('selects several objects, moves them together, aligns and distributes them', async ({ page, workspace }) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const original = JSON.parse(await readFile(layoutPath, 'utf8')).objects;
  const readObjects = async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects;
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const series = stage.locator('[data-object-id="series"]');
  const summary = stage.locator('[data-object-id="summary"]');
  const credit = stage.locator('[data-object-id="credit"]');
  await series.click();
  await summary.click({ modifiers: ['Shift'] });
  await credit.click({ modifiers: ['Shift'] });
  await expect(page.locator('#object-name')).toHaveText('3 objects');
  await expect(stage.locator('.editor-group-outline')).toHaveCount(2);

  // Dragging one selected object moves the whole selection.
  await dragBy(page, summary, 0, 60);
  await expect.poll(async () => (await readObjects()).series.position.y).not.toBe(original.series.position.y);
  const moved = await readObjects();
  const dy = moved.summary.position.y - original.summary.position.y;
  expect(dy).toBeGreaterThan(20);
  expect(moved.series.position.y - original.series.position.y).toBe(dy);
  expect(moved.credit.position.y - original.credit.position.y).toBe(dy);
  // The group may snap sideways, but every member moves by the same amount.
  const dx = moved.summary.position.x - original.summary.position.x;
  expect(moved.series.position.x - original.series.position.x).toBe(dx);
  expect(moved.credit.position.x - original.credit.position.x).toBe(dx);

  await page.getByRole('button', { name: 'Align right edges' }).click();
  await expect.poll(async () => {
    const objects = await readObjects();
    return new Set(['series', 'summary', 'credit'].map((id) => objects[id].position.x + objects[id].size.width)).size;
  }).toBe(1);

  await page.getByRole('button', { name: 'Distribute vertically' }).click();
  await expect.poll(async () => {
    const objects = await readObjects();
    const [first, middle, last] = ['series', 'summary', 'credit'].map((id) => objects[id]);
    const gapA = middle.position.y - (first.position.y + first.size.height);
    const gapB = last.position.y - (middle.position.y + middle.size.height);
    return Math.abs(gapA - gapB) <= 1;
  }).toBe(true);

  // A style change applies to every selected object.
  await page.getByLabel('Text color', { exact: true }).fill('#123456');
  await expect.poll(async () => {
    const objects = await readObjects();
    return ['series', 'summary', 'credit'].every((id) => objects[id].style.color === '#123456');
  }).toBe(true);

  // Undo reverses the color, the distribution, the alignment and the move.
  for (let step = 0; step < 4; step++) await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(readObjects).toEqual(original);

  // A marquee drag on empty canvas selects what it touches; Delete removes all of them.
  await page.keyboard.press('Escape');
  const canvasBox = (await stage.locator('.slide-canvas').boundingBox())!;
  const creditBox = (await credit.boundingBox())!;
  const summaryBox = (await summary.boundingBox())!;
  await page.mouse.move(canvasBox.x + 6, summaryBox.y + 4);
  await page.mouse.down();
  await page.mouse.move(creditBox.x + 30, creditBox.y + creditBox.height + 6, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('#object-name')).toHaveText('2 objects');
  await page.keyboard.press('Delete');
  await expect(summary).toHaveCount(0);
  await expect(credit).toHaveCount(0);
  await expect(series).toBeVisible();
  const source = await readFile(path.join(workspace.root, 'slides/introduction.mdx'), 'utf8');
  expect(source).not.toContain('id="summary"');
  expect(source).not.toContain('id="credit"');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(summary).toBeVisible();
  await expect(credit).toBeVisible();
});

test('keeps an image aspect ratio while resizing unless Shift is held', async ({ page, workspace }) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  await page.goto(workspace.editorUrl);
  const paper = page.locator('#slide-viewport [data-object-id="paper"]');
  await paper.click();
  const handle = page.getByRole('button', { name: 'Resize selected object' });
  const start = await center(handle);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 80, start.y - 10, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects.paper.size.width).toBeLessThan(477);
  const { width, height } = JSON.parse(await readFile(layoutPath, 'utf8')).objects.paper.size;
  expect(Math.abs(width / height - 477 / 632)).toBeLessThan(0.01);
});
