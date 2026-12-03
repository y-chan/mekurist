import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Locator } from '@playwright/test';
import { test } from './fixture';

/**
 * Where the text sits inside an element, in screen pixels: the space above and
 * below its glyphs. Half of the line's leading is always on each side.
 */
function placement(locator: Locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    return { above: text.top - box.top, below: box.bottom - text.bottom, textHeight: text.height, boxHeight: box.height };
  });
}

test('aligns text to the top, middle or bottom of its box', async ({ page, workspace }, info) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const readObjects = async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects;
  // Taller boxes leave room to align in, and a bold word keeps inline markup in the text.
  const layout = JSON.parse(await readFile(layoutPath, 'utf8'));
  layout.objects.summary.size.height = 240;
  layout.objects.credit.size.height = 80;
  await writeFile(layoutPath, `${JSON.stringify(layout, null, 2)}\n`);
  const source = (await readFile(sourcePath, 'utf8')).replace('Slides made from Markdown', 'Slides made from **Markdown**');
  await writeFile(sourcePath, source);

  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const summary = stage.locator('[data-object-id="summary"]');
  const credit = stage.locator('[data-object-id="credit"]');
  const top = page.getByRole('button', { name: 'Align to top', exact: true });
  const middle = page.getByRole('button', { name: 'Align to middle', exact: true });
  const bottom = page.getByRole('button', { name: 'Align to bottom', exact: true });
  await expect(summary.locator('strong')).toHaveText('Markdown');

  await summary.click();
  await expect(page.locator('#object-id')).toHaveText('summary');
  await expect(top).toBeVisible();
  await expect(top).toHaveAttribute('aria-pressed', 'true');
  const initial = await placement(summary);
  const leading = initial.above;
  expect(leading).toBeLessThan(5);
  expect(initial.below).toBeGreaterThan(20);
  const near = (value: number, expected: number) => Math.abs(value - expected) < 1.5;

  await middle.click();
  await expect(middle).toHaveAttribute('aria-pressed', 'true');
  await expect(summary).toHaveCSS('align-content', 'center');
  const centered = await placement(summary);
  expect(Math.abs(centered.above - centered.below)).toBeLessThan(1.5);
  // The text wraps exactly as before: only its place in the box changes.
  expect(centered.textHeight).toBeCloseTo(initial.textHeight, 1);
  await expect.poll(async () => (await readObjects()).summary.verticalAlign).toBe('middle');

  await bottom.click();
  await expect(bottom).toHaveAttribute('aria-pressed', 'true');
  await expect(middle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => near((await placement(summary)).below, leading)).toBe(true);
  await expect.poll(async () => (await readObjects()).summary.verticalAlign).toBe('bottom');
  expect(Object.keys((await readObjects()).summary)).toEqual(['position', 'size', 'verticalAlign', 'style']);
  const bottomAligned = await placement(summary);
  const summaryBox = (await summary.boundingBox())!;

  // The editing field covers the box and keeps the text at the bottom while it is edited.
  await summary.dblclick();
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  await expect(field).toBeFocused();
  const fieldBox = (await field.boundingBox())!;
  expect(fieldBox.x).toBeCloseTo(summaryBox.x, 0);
  expect(fieldBox.y).toBeCloseTo(summaryBox.y, 0);
  expect(fieldBox.height).toBeCloseTo(summaryBox.height, 0);
  const editing = await placement(field);
  expect(near(editing.above, bottomAligned.above)).toBe(true);
  expect(near(editing.below, leading)).toBe(true);
  await page.screenshot({ path: info.outputPath('editing.png') });
  await page.keyboard.insertText(' Edited');
  expect(near((await placement(field)).below, leading)).toBe(true);
  await page.keyboard.press('Enter');
  await expect.poll(() => readFile(sourcePath, 'utf8')).toContain('room to move. Edited</Text>');
  await expect(field).toHaveCount(0);
  await expect(summary).toContainText('move. Edited');
  await expect(summary.locator('strong')).toHaveText('Markdown');
  await expect.poll(async () => near((await placement(summary)).below, leading)).toBe(true);

  // Undo takes back the text edit, then the change to the bottom.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => readFile(sourcePath, 'utf8')).toBe(source);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await readObjects()).summary.verticalAlign).toBe('middle');
  await expect(summary).toHaveCSS('align-content', 'center');

  // Several selected text boxes change together, as one undo step.
  await summary.click();
  await credit.click({ modifiers: ['Shift'] });
  await expect(page.locator('#object-name')).toHaveText('2 objects');
  await bottom.click();
  await expect.poll(async () => {
    const objects = await readObjects();
    return [objects.summary.verticalAlign, objects.credit.verticalAlign];
  }).toEqual(['bottom', 'bottom']);
  await expect(credit).toHaveCSS('align-content', 'end');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => {
    const objects = await readObjects();
    return [objects.summary.verticalAlign, objects.credit.verticalAlign];
  }).toEqual(['middle', undefined]);
  await expect(credit).toHaveCSS('align-content', 'normal');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => {
    const objects = await readObjects();
    return [objects.summary.verticalAlign, objects.credit.verticalAlign];
  }).toEqual(['bottom', 'bottom']);

  // A plain-text field is a textarea, which places bottom-aligned text with padding above it.
  await page.keyboard.press('Escape');
  await credit.click();
  await expect(page.locator('#object-id')).toHaveText('credit');
  // The free space below a single line of text, in canvas pixels.
  const creditSpace = await credit.evaluate((element: HTMLElement) => element.offsetHeight - parseFloat(getComputedStyle(element).lineHeight));
  const creditPlacement = await placement(credit);
  expect(creditPlacement.above / creditPlacement.boxHeight).toBeGreaterThan(creditSpace / 80);
  await credit.dblclick();
  await expect(field).toBeFocused();
  await expect(field).toHaveJSProperty('tagName', 'TEXTAREA');
  const fieldPadding = await field.evaluate((input) => parseFloat(getComputedStyle(input).paddingTop));
  expect(Math.abs(fieldPadding - creditSpace)).toBeLessThan(1);
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);

  // Returning to the top removes the field.
  await summary.click();
  await top.click();
  await expect.poll(async () => (await readObjects()).summary.verticalAlign).toBeUndefined();
  await expect.poll(async () => near((await placement(summary)).above, leading)).toBe(true);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await readObjects()).summary.verticalAlign).toBe('bottom');

  // Images have no text to align.
  await stage.locator('[data-object-id="paper"]').click();
  await expect(top).toBeHidden();

  // The static presenter renders the same placement.
  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/#introduction', siteUrl).href);
    const slide = page.locator('.presenter-slide.is-active');
    await expect(slide).toHaveAttribute('data-slide-id', 'introduction');
    const presented = slide.locator('[data-object-id="summary"]');
    await expect(presented).toHaveCSS('align-content', 'end');
    expect(await presented.evaluate((element) => element.style.viewTransitionName)).toMatch(/^mkobj-/);
    // The presenter scales the slide differently, so compare fractions of the box.
    const shown = await placement(presented);
    expect(shown.above / shown.boxHeight).toBeCloseTo(bottomAligned.above / bottomAligned.boxHeight, 2);
    expect(shown.below / shown.boxHeight).toBeCloseTo(bottomAligned.below / bottomAligned.boxHeight, 2);
    await expect(slide.locator('[data-object-id="credit"]')).toHaveCSS('align-content', 'end');
    await page.screenshot({ path: info.outputPath('presenter.png') });
  });
});
