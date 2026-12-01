import { expect } from '@playwright/test';
import { test } from './fixture';

test('dragging an object snaps to a slide edge and clears the guide on release', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const canvas = page.locator('#slide-viewport .slide-canvas');
  const photo = canvas.locator('[data-object-id="paper"]');
  await expect(photo).toBeVisible();
  const canvasBox = (await canvas.boundingBox())!;
  const photoBox = (await photo.boundingBox())!;
  const x = photoBox.x + photoBox.width / 2;
  const y = photoBox.y + photoBox.height / 2;
  const rightEdge = x + canvasBox.x + canvasBox.width - photoBox.x - photoBox.width;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(rightEdge - 3, y, { steps: 5 });
  const guide = canvas.locator('.editor-snap-guide[data-axis="x"]');
  await expect(guide).toBeVisible();
  await expect.poll(async () => {
    const box = (await photo.boundingBox())!;
    return Math.abs(box.x + box.width - canvasBox.x - canvasBox.width);
  }).toBeLessThan(1);

  await expect(page.waitForRequest((request) =>
    request.url().endsWith('/api/layout') && request.method() === 'PUT', { timeout: 700 },
  )).rejects.toThrow(/Timeout/);
  await expect(page.locator('#save-label')).toHaveText('Unsaved');
  await page.mouse.up();
  await expect(guide).toHaveCount(0);
  const left = await photo.evaluate((element) => element.style.left);
  await expect(page.locator('#save-label')).toHaveText('Saved');
  await page.reload();
  await expect(photo).toHaveCSS('left', left);

  await photo.click();
  const positionX = page.getByRole('spinbutton', { name: 'X position' });
  await positionX.fill('730');
  await expect(photo).toHaveCSS('left', '730px');
  await expect(page.locator('#save-label')).toHaveText('Saved');
  await page.reload();
  await expect(photo).toHaveCSS('left', '730px');
});
