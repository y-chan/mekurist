import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixture';

type Crop = { x: number; y: number; width: number; height: number };

/** Set the crop bar's zoom slider, as dragging its thumb does. */
async function setZoom(page: Page, percent: number) {
  await page.locator('#crop-zoom').evaluate((input, value) => {
    (input as HTMLInputElement).value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, percent);
}

/**
 * The part of the image a frame shows, as fractions of the image, measured from
 * the rendered boxes of the frame and the image inside it.
 */
async function visibleRegion(frame: Locator): Promise<Crop> {
  const outer = (await frame.boundingBox())!;
  const image = (await frame.locator('img').boundingBox())!;
  return {
    x: (outer.x - image.x) / image.width,
    y: (outer.y - image.y) / image.height,
    width: outer.width / image.width,
    height: outer.height / image.height,
  };
}

function expectRegion(actual: Crop, expected: Crop) {
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(actual[key]).toBeCloseTo(expected[key], 2);
}

test('crops the sample photo, undoes, resets and presents the crop', async ({ page, workspace }, info) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const readLayout = async () => JSON.parse(await readFile(layoutPath, 'utf8'));
  const original = await readLayout();
  // The sample photo is 820 × 1230 and fills a 477 × 632 box with objectFit: cover.
  expect(original.objects.paper).toMatchObject({ position: { x: 730, y: 58 }, size: { width: 477, height: 632 } });
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  const paper = stage.locator('[data-object-id="paper"]');
  const cropBar = page.getByRole('toolbar', { name: 'Crop image' });
  const overlay = stage.locator('.editor-crop-overlay');

  await paper.click();
  await expect(page.locator('#object-kind')).toHaveText('IMAGE');
  await expect(page.locator('#image-fields')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reset crop' })).toBeDisabled();

  // Double-click to crop: the whole image appears behind the frame, which keeps its place.
  await paper.dblclick();
  await expect(cropBar).toBeVisible();
  await expect(overlay).toBeVisible();
  await expect(paper).toHaveCSS('visibility', 'hidden');
  const frameBox = (await overlay.locator('.editor-crop-frame').boundingBox())!;
  const paperBox = (await paper.boundingBox())!;
  expect(frameBox.x).toBeCloseTo(paperBox.x, 0);
  expect(frameBox.width).toBeCloseTo(paperBox.width, 0);
  // It starts where objectFit: cover showed the photo: full width, centered vertically.
  await expect(page.locator('#crop-zoom-value')).toHaveText('100%');
  const ghost = overlay.locator('.editor-crop-ghost');
  const startGhost = (await ghost.boundingBox())!;
  expect(startGhost.width).toBeCloseTo(frameBox.width, 0);
  expect(startGhost.height).toBeGreaterThan(frameBox.height + 50);

  // Zoom to 200% around the center, then drag the image up and to the left.
  await setZoom(page, 200);
  await expect(page.locator('#crop-zoom-value')).toHaveText('200%');
  const zoomed = (await ghost.boundingBox())!;
  expect(zoomed.width).toBeCloseTo(frameBox.width * 2, 0);
  const center = { x: frameBox.x + frameBox.width / 2, y: frameBox.y + frameBox.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x - 30, center.y - 20, { steps: 5 });
  await page.mouse.move(center.x - 60, center.y - 40, { steps: 5 });
  await page.mouse.up();
  const panned = (await ghost.boundingBox())!;
  expect(panned.x).toBeCloseTo(zoomed.x - 60, 0);
  expect(panned.y).toBeCloseTo(zoomed.y - 40, 0);
  await page.screenshot({ path: info.outputPath('crop-mode.png') });
  await expect.poll(readLayout).toEqual(original);

  // Enter applies the crop as layout data; the frame now clips the image.
  await page.keyboard.press('Enter');
  await expect(cropBar).toBeHidden();
  await expect(overlay).toHaveCount(0);
  await expect.poll(async () => (await readLayout()).objects.paper.crop).toBeDefined();
  const cropped = await readLayout();
  const crop: Crop = cropped.objects.paper.crop;
  // The frame is 477 / 1280 of a slide shown at the stage's scale.
  const scale = frameBox.width / 477;
  const naturalScale = 477 / 820 * 2;
  expect(crop.width).toBeCloseTo(0.5, 3);
  expect(crop.height).toBeCloseTo(632 / (1230 * naturalScale), 3);
  expect(crop.x).toBeCloseTo(0.25 + 60 / scale / (820 * naturalScale), 2);
  expect(crop.y).toBeCloseTo((1 - crop.height) / 2 + 40 / scale / (1230 * naturalScale), 2);
  expect(cropped.objects.paper).toEqual({ ...original.objects.paper, crop });
  expect(Object.keys(cropped.objects.paper)).toEqual(['position', 'size', 'crop', 'style']);
  await expect(paper).toHaveJSProperty('tagName', 'SPAN');
  await expect(paper).toHaveCSS('overflow', 'hidden');
  await expect(paper).toHaveCSS('visibility', 'visible');
  await expect(paper.locator('img')).toHaveAttribute('alt', /Ivory pages/);
  expectRegion(await visibleRegion(paper), crop);
  const croppedBox = (await paper.boundingBox())!;
  expect(croppedBox.width).toBeCloseTo(paperBox.width, 0);
  expect(croppedBox.height).toBeCloseTo(paperBox.height, 0);
  await expect(page.locator('#image-crop-state')).toHaveText('CROPPED');
  await page.screenshot({ path: info.outputPath('cropped.png') });

  // Undo and redo the crop as one step each.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(readLayout).toEqual(original);
  await expect(paper).toHaveJSProperty('tagName', 'IMG');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(readLayout).toEqual(cropped);
  await expect(paper).toHaveJSProperty('tagName', 'SPAN');
  expectRegion(await visibleRegion(paper), crop);

  // Enter starts cropping a selected image; Esc cancels and leaves the file as it was.
  await paper.click();
  await page.keyboard.press('Enter');
  await expect(cropBar).toBeVisible();
  await expect(page.locator('#crop-zoom-value')).toHaveText('200%');
  await setZoom(page, 350);
  await page.keyboard.press('Escape');
  await expect(cropBar).toBeHidden();
  await page.waitForTimeout(700);
  expect(await readLayout()).toEqual(cropped);
  expectRegion(await visibleRegion(paper), crop);
  // The Inspector button starts cropping too; Done without a change writes nothing.
  await page.getByRole('button', { name: 'Crop', exact: true }).click();
  await expect(cropBar).toBeVisible();
  await cropBar.getByRole('button', { name: 'Done' }).click();
  await expect(cropBar).toBeHidden();
  await page.waitForTimeout(700);
  expect(await readLayout()).toEqual(cropped);

  // Resizing keeps the crop: the same region fills the smaller frame.
  await paper.click();
  const handle = page.locator('[data-editor-resize-handle]');
  const handleBox = (await handle.boundingBox())!;
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x - 40, handleBox.y - 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await readLayout()).objects.paper.size.width).toBeLessThan(477);
  const resized = (await readLayout()).objects.paper;
  expect(resized.crop).toEqual(crop);
  expect(resized.size.width / resized.size.height).toBeCloseTo(477 / 632, 2);
  expectRegion(await visibleRegion(paper), crop);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(readLayout).toEqual(cropped);

  // Reset crop shows the whole photo where it was by growing the box around it.
  await paper.click();
  await page.getByRole('button', { name: 'Reset crop' }).click();
  await expect.poll(async () => (await readLayout()).objects.paper.crop).toBeUndefined();
  const reset = (await readLayout()).objects.paper;
  expect(reset.size).toEqual({ width: 954, height: Math.round(632 / crop.height) });
  expect(reset.position.x).toBe(Math.round(730 - crop.x * 954));
  await expect(paper).toHaveJSProperty('tagName', 'IMG');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(readLayout).toEqual(cropped);
  await expect(paper).toHaveJSProperty('tagName', 'SPAN');

  // The static presenter renders the same region.
  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/#introduction', siteUrl).href);
    const slide = page.locator('.presenter-slide.is-active');
    await expect(slide).toHaveAttribute('data-slide-id', 'introduction');
    const presented = slide.locator('[data-object-id="paper"]');
    await expect(presented).toHaveJSProperty('tagName', 'SPAN');
    await expect(presented).toHaveCSS('overflow', 'hidden');
    await expect.poll(() => presented.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await presented.evaluate((element) => element.style.viewTransitionName)).toMatch(/^mkobj-/);
    expectRegion(await visibleRegion(presented), crop);
    await page.screenshot({ path: info.outputPath('presenter.png') });
  });
});
