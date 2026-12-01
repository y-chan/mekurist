import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('keeps the object list in sync with canvas selection and source renders', async ({ page, workspace }) => {
  const workflowPath = path.join(workspace.root, 'slides/workflow.md');
  await page.goto(workspace.editorUrl);
  const slides = page.getByRole('tab', { name: /^Slides/ });
  const objects = page.getByRole('tab', { name: 'Objects' });
  await expect(slides).toHaveAttribute('aria-selected', 'true');
  await slides.press('ArrowRight');
  await expect(objects).toBeFocused();
  await expect(objects).toHaveAttribute('aria-selected', 'true');

  const list = page.locator('#object-list');
  const headline = page.locator('#slide-viewport [data-object-id="headline"]');
  const headlineItem = list.locator('[data-list-object-id="headline"]');
  await expect(headlineItem).toBeVisible();
  await headlineItem.click();
  await expect(headline).toBeFocused();
  await expect(headlineItem).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#object-id')).toHaveText('headline');
  await expect(page.getByRole('textbox', { name: 'Text', exact: true })).toHaveCount(0);

  const summaryItem = list.locator('[data-list-object-id="summary"]');
  await page.locator('#slide-viewport [data-object-id="paper"]').click();
  await expect(list.locator('[data-list-object-id="paper"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(summaryItem).toHaveAttribute('aria-pressed', 'false');

  await page.locator('#slides-tab').click();
  await page.locator('#slide-list button[data-slide-id="workflow"]').click();
  await expect(page.locator('#slide-viewport .slide-canvas')).toHaveAttribute('data-slide-id', 'workflow');
  await page.locator('#objects-tab').click();
  const canvasHeading = page.locator('#slide-viewport h1');
  const markdownHeading = list.getByRole('button', { name: await canvasHeading.innerText(), exact: true });
  await expect(markdownHeading).toBeVisible();
  expect(await list.locator('.object-list-item').count()).toBeGreaterThan(1);
  await markdownHeading.click();
  await expect(canvasHeading).toBeFocused();
  await expect(markdownHeading).toHaveAttribute('aria-pressed', 'true');

  await writeFile(workflowPath, '# Outside update\n');
  const updatedHeading = list.getByRole('button', { name: 'Outside update' });
  await expect(updatedHeading).toBeVisible({ timeout: 8_000 });
  await expect(list.locator('.object-list-item')).toHaveCount(1);
  await expect(page.locator('#object-list-empty')).toBeHidden();

  await page.locator('#slides-tab').click();
  await page.locator('#slide-list button[data-slide-id="introduction"]').click();
  await expect(page.locator('#slide-viewport .slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  await page.locator('#objects-tab').click();
  await expect(list.locator('[data-list-object-id="headline"]')).toBeVisible();
  await expect(updatedHeading).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 710 });
  await expect(objects).toBeVisible();
  await expect(list.locator('[data-list-object-id="headline"]')).toBeVisible();
  const frame = page.locator('#slide-frame');
  await expect(frame).toBeInViewport();
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeLessThan(390);
  const fitWidth = (await frame.boundingBox())!.width;
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThan(fitWidth);
  await page.getByRole('button', { name: 'Fit slide to view' }).click();
  await expect.poll(async () => (await frame.boundingBox())!.width).toBe(fitWidth);
});
