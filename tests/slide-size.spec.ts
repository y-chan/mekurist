import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('changes the slide size from the Inspector, undoes it byte for byte and presents the new size', async ({ page, workspace }) => {
  const manifest = async () => JSON.parse(await readFile(path.join(workspace.root, 'presentation.json'), 'utf8'));
  const layout = async (id: string) => JSON.parse(await readFile(path.join(workspace.root, `slides/${id}.layout.json`), 'utf8'));
  const projectFiles = async () => {
    const names = ['presentation.json', ...(await readdir(path.join(workspace.root, 'slides'))).map((name) => `slides/${name}`)];
    return Object.fromEntries(await Promise.all(names.sort().map(async (name) =>
      [name, (await readFile(path.join(workspace.root, name))).toString('base64')] as const)));
  };
  const original = await projectFiles();
  expect((await layout('introduction')).objects.headline).toMatchObject({
    position: { x: 66, y: 153 }, size: { width: 700, height: 254 }, style: { fontSize: 113 },
  });

  await page.goto(workspace.editorUrl);
  const canvas = page.locator('#slide-viewport .slide-canvas');
  await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
  await page.keyboard.press('Escape');
  await expect(page.locator('#canvas-size-current')).toHaveText('16:9 · 1280 × 720');
  await expect(page.locator('#stage-caption-text')).toHaveText('16:9 · 1280 × 720');

  // 16:9 → 4:3 scales by min(1440 / 1280, 1080 / 720) = 1.125 and centers vertically (+135 px).
  await page.getByLabel('Slide size', { exact: true }).selectOption('4:3');
  await expect(page.getByLabel('Slide width')).toHaveValue('1440');
  await expect(page.getByLabel('Slide height')).toHaveValue('1080');
  await expect(page.getByRole('button', { name: 'Scale content' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Apply size' }).click();

  await expect.poll(async () => {
    const { width, height, theme } = await manifest();
    return { width, height, theme };
  }).toEqual({ width: 1440, height: 1080, theme: { fontSize: 31.5 } });
  const converted = await layout('introduction');
  expect(converted.objects.headline).toEqual({
    position: { x: 74, y: 307 },
    size: { width: 788, height: 286 },
    style: { color: '#101f2b', fontSize: 127.13, fontWeight: 730, letterSpacing: '-0.035em', lineHeight: 0.94 },
  });
  expect(converted.objects.paper.style.borderRadius).toBe('20.25px');

  await expect(page.locator('#stage-caption-text')).toHaveText('4:3 · 1440 × 1080');
  await expect(page.locator('#slide-dimensions')).toHaveText('1440 × 1080');
  await expect(page.locator('#canvas-size-current')).toHaveText('4:3 · 1440 × 1080');
  await expect(canvas).toHaveCSS('width', '1440px');
  await expect(canvas).toHaveCSS('height', '1080px');
  await expect(canvas.locator('[data-object-id="headline"]')).toHaveCSS('left', '74px');
  await expect(canvas.locator('[data-object-id="headline"]')).toHaveCSS('top', '307px');
  const thumbnail = page.locator('#slide-list [data-slide-id="introduction"] .slide-thumbnail-live .slide-canvas');
  await expect(thumbnail).toHaveCSS('width', '1440px');

  // Undo puts back every file exactly as it was.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(projectFiles).toEqual(original);
  await expect(canvas).toHaveCSS('width', '1280px');
  await expect(page.locator('#stage-caption-text')).toHaveText('16:9 · 1280 × 720');
  await expect(canvas.locator('[data-object-id="headline"]')).toHaveCSS('top', '153px');

  await page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(async () => (await manifest()).width).toBe(1440);
  await expect(canvas).toHaveCSS('width', '1440px');
  expect(await layout('introduction')).toEqual(converted);

  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/#introduction', siteUrl).href);
    await expect(page.locator('.presenter')).toHaveAttribute('data-width', '1440');
    await expect(page.locator('.presenter')).toHaveAttribute('data-height', '1080');
    const active = page.locator('.presenter-slide.is-active .slide-canvas');
    await expect(active).toHaveCSS('width', '1440px');
    await expect(active.locator('[data-object-id="headline"]')).toHaveCSS('top', '307px');
  });
});
