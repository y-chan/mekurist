import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixture';

async function center(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drag from one point to another in small steps, optionally with Shift held. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, shift = false) {
  await page.mouse.move(from.x, from.y);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

test('inserts lines and arrows, styles them, drags their endpoints and presents them', async ({ page, workspace }, info) => {
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const originalSource = await readFile(sourcePath, 'utf8');
  const readLayout = async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects;
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  const toolbar = page.getByRole('toolbar', { name: 'Insert' });

  // A line from the toolbar: horizontal, centered, 3px on the 1280px sample slide.
  await toolbar.getByRole('button', { name: 'Line' }).click();
  const line = stage.locator('[data-object-id="line"]');
  await expect(line).toHaveAttribute('data-line-head', 'none');
  await expect(page.locator('#object-kind')).toHaveText('LINE');
  await expect(page.locator('#line-style-fields')).toBeVisible();
  await expect(page.locator('#text-style-fields')).toBeHidden();
  await expect(page.getByLabel('Fill color')).toBeHidden();
  await expect(page.locator('[data-editor-resize-handle]')).toBeHidden();
  await expect(page.locator('[data-editor-line-handle]')).toHaveCount(2);
  expect(await readFile(sourcePath, 'utf8')).toBe(`${originalSource}\n<Line id="line" />\n`);
  expect((await readLayout()).line).toEqual({
    position: { x: 480, y: 348 },
    size: { width: 320, height: 24 },
    style: { color: '#36597d', '--line-width': 3 },
  });

  // A press of A adds an arrow with its head at the end.
  await page.keyboard.press('a');
  const arrow = stage.locator('[data-object-id="arrow"]');
  await expect(arrow).toHaveAttribute('data-line-head', 'end');
  await expect(page.locator('#object-id')).toHaveText('arrow');
  await expect(arrow.locator('[data-line-part="head-end"]')).toBeVisible();
  expect(await readFile(sourcePath, 'utf8')).toContain('<Arrow id="arrow" />');
  const inserted = (await readLayout()).arrow;

  // Stroke styles are layout overrides and apply without touching the source.
  await page.getByLabel('Stroke color').fill('#cc3300');
  await expect(arrow).toHaveCSS('color', 'rgb(204, 51, 0)');
  await page.getByLabel('Stroke width').fill('8');
  const shaft = arrow.locator('[data-line-part="shaft"]');
  await expect(shaft).toHaveCSS('border-top-width', '8px');
  await page.getByRole('button', { name: 'Dashed', exact: true }).click();
  await expect(shaft).toHaveCSS('border-top-style', 'dashed');
  await expect(page.getByRole('button', { name: 'Dashed', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // The box grows around the line to hold the larger arrowheads.
  await expect.poll(async () => (await readLayout()).arrow).toEqual({
    position: { x: inserted.position.x, y: inserted.position.y - 6 },
    size: { width: 320, height: 36 },
    style: { color: '#cc3300', '--line-width': 8, '--line-style': 'dashed' },
  });
  const styledSource = await readFile(sourcePath, 'utf8');

  // Arrowheads are a prop in the source.
  await page.getByRole('button', { name: 'Arrowheads at both ends' }).click();
  await expect(arrow.locator('[data-line-part="head-start"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Arrowheads at both ends' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#object-id')).toHaveText('arrow');
  expect(await readFile(sourcePath, 'utf8')).toBe(styledSource.replace('<Arrow id="arrow" />', '<Arrow id="arrow" head="both" />'));
  const beforeDrag = await readLayout();

  // Dragging the end point turns and stretches the arrow around its fixed start.
  const scale = (await stage.locator('.slide-canvas').boundingBox())!.width / 1280;
  const endHandle = page.locator('[data-editor-line-handle="end"]');
  const end = await center(endHandle);
  await drag(page, end, { x: end.x, y: end.y - 160 * scale });
  await expect.poll(async () => (await readLayout()).arrow.rotation).toBeCloseTo(-26.57, 0);
  const dragged = (await readLayout()).arrow;
  expect(dragged.size.width).toBeCloseTo(357.8, -0.5);
  expect(dragged.size.height).toBe(36);
  expect(dragged.style).toEqual(beforeDrag.arrow.style);
  const radians = (dragged.rotation * Math.PI) / 180;
  const start = {
    x: dragged.position.x + dragged.size.width / 2 - (Math.cos(radians) * dragged.size.width) / 2,
    y: dragged.position.y + dragged.size.height / 2 - (Math.sin(radians) * dragged.size.width) / 2,
  };
  expect(start.x).toBeCloseTo(beforeDrag.arrow.position.x, 0);
  expect(start.y).toBeCloseTo(beforeDrag.arrow.position.y + 18, 0);
  await info.attach('arrow', { body: await page.screenshot(), contentType: 'image/png' });

  // One drag is one undo step.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await readLayout()).arrow).toEqual(beforeDrag.arrow);
  await expect(arrow).toHaveAttribute('data-line-head', 'both');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await readLayout()).arrow.rotation).toBe(dragged.rotation);

  // Shift snaps the angle to 15° steps while the start point moves.
  await arrow.click();
  await expect(page.locator('[data-editor-line-handle="start"]')).toBeVisible();
  const startHandle = await center(page.locator('[data-editor-line-handle="start"]'));
  await drag(page, startHandle, { x: startHandle.x - 40 * scale, y: startHandle.y + 70 * scale }, true);
  await expect.poll(async () => Math.abs((await readLayout()).arrow.rotation % 15)).toBe(0);
  expect((await readLayout()).arrow.rotation).not.toBe(dragged.rotation);

  // The static presenter draws the same line and arrow.
  await expect(page.locator('#save-label')).toHaveText('Saved');
  const saved = (await readLayout()).arrow;
  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/', siteUrl).href);
    const slide = page.locator('.presenter-slide.is-active');
    const presented = slide.locator('[data-object-id="arrow"]');
    await expect(presented).toHaveAttribute('data-line-head', 'both');
    await expect(presented).toHaveCSS('color', 'rgb(204, 51, 0)');
    expect(await presented.evaluate((element) => element.style.width)).toBe(`${saved.size.width}px`);
    await expect(presented.locator('[data-line-part="shaft"]')).toHaveCSS('border-top-style', 'dashed');
    await expect(presented.locator('[data-line-part="shaft"]')).toHaveCSS('border-top-width', '8px');
    await expect(presented.locator('[data-line-part="head-start"]')).toBeVisible();
    expect(await presented.evaluate((element) => element.style.transform)).toBe(`rotate(${saved.rotation}deg)`);
    expect(await presented.evaluate((element) => element.style.viewTransitionName)).toMatch(/^mkobj-/);
    await expect(slide.locator('[data-object-id="line"] [data-line-part="shaft"]')).toHaveCSS('border-top-width', '3px');
    await info.attach('presenter', { body: await page.screenshot(), contentType: 'image/png' });
  });
});

test('shows inserted lines in the slide thumbnail', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  await page.keyboard.press('l');
  await expect(stage.locator('[data-object-id="line"]')).toBeVisible();
  const thumbnail = page.locator('#slide-list [data-slide-id="introduction"]');
  await expect(thumbnail.locator('[data-object-id="line"] [data-line-part="shaft"]')).toHaveCount(1);
});
