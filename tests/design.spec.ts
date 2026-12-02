import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('sets the theme, master elements, layouts and sections from the Inspector', async ({ page, workspace }) => {
  const manifestPath = path.join(workspace.root, 'presentation.json');
  const manifest = async () => JSON.parse(await readFile(manifestPath, 'utf8'));
  const total = (await manifest()).slides.length;
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const canvas = stage.locator('.slide-canvas');
  await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
  await page.keyboard.press('Escape');

  // Master text applies to every slide; page numbers follow the slide order.
  await page.getByLabel('Author', { exact: true }).fill('Ada');
  await page.getByLabel('Author', { exact: true }).press('Enter');
  await expect.poll(async () => (await manifest()).master).toEqual({ author: 'Ada' });
  await page.getByLabel('Footer text').fill('{author} · {title}');
  await page.getByLabel('Footer text').press('Enter');
  await page.getByLabel('Page number format').fill('{page} / {total}');
  await page.getByLabel('Page number format').press('Enter');
  await expect(canvas.locator('.slide-master-footer-text')).toHaveText('Ada · The open web');
  await expect(canvas.locator('.slide-master-page')).toHaveText(`1 / ${total}`);
  await expect.poll(async () => (await manifest()).master).toEqual({ author: 'Ada', footer: '{author} · {title}', pageNumber: '{page} / {total}' });

  // The title layout hides the page number unless the slide shows it.
  await page.getByLabel('Slide layout').selectOption('title');
  await expect(canvas).toHaveAttribute('data-layout', 'title');
  await expect(canvas.locator('.slide-master-page')).toHaveCount(0);
  await expect.poll(async () => (await manifest()).slides[0].layout).toBe('title');
  const pageToggle = page.locator('[data-master-toggle="pageNumber"]');
  await expect(pageToggle).toHaveAttribute('aria-pressed', 'false');
  await pageToggle.click();
  await expect(canvas.locator('.slide-master-page')).toHaveText(`1 / ${total}`);
  await expect.poll(async () => (await manifest()).slides[0].show).toEqual(['pageNumber']);
  await page.locator('[data-master-toggle="footer"]').click();
  await expect(canvas.locator('.slide-master-footer-text')).toHaveCount(0);
  await expect.poll(async () => (await manifest()).slides[0].hide).toEqual(['footer']);

  // A section carries over to later slides.
  await page.locator('#slide-list button[data-slide-id="turn-the-page"]').click();
  await expect(canvas).toHaveAttribute('data-slide-id', 'turn-the-page');
  await page.getByLabel('Section name').fill('Part two');
  await page.getByLabel('Section name').press('Enter');
  await expect.poll(async () => (await manifest()).slides[1].section).toBe('Part two');
  await page.getByLabel('Header text').fill('{section}');
  await page.getByLabel('Header text').press('Enter');
  await expect(canvas.locator('.slide-master-header')).toHaveText('Part two');
  await page.locator('#slide-list button[data-slide-id="workflow"]').click();
  await expect(canvas.locator('.slide-master-header')).toHaveText('Part two');
  await expect(canvas.locator('.slide-master-page')).toHaveText(`3 / ${total}`);

  // Theme and slide background.
  await page.getByLabel('Theme', { exact: true }).selectOption('paper');
  await expect.poll(async () => (await manifest()).theme).toEqual({ preset: 'paper' });
  await expect(canvas).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.getByLabel('Theme accent color').fill('#cc0066');
  await expect.poll(async () => (await manifest()).theme).toEqual({ preset: 'paper', accent: '#cc0066' });
  await page.getByLabel('Slide background').fill('#112233');
  await expect(canvas).toHaveCSS('background-color', 'rgb(17, 34, 51)');
  await expect.poll(async () => (await manifest()).slides[2].background).toBe('#112233');

  // Undo reverses the background and then the accent color.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await manifest()).slides[2].background).toBeUndefined();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await manifest()).theme).toEqual({ preset: 'paper' });

  // An external edit to the theme reaches the open editor.
  const edited = await manifest();
  edited.theme = { preset: 'dark' };
  await writeFile(manifestPath, `${JSON.stringify(edited, null, 2)}\n`);
  await expect(page.getByLabel('Theme', { exact: true })).toHaveValue('dark');

  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/#introduction', siteUrl).href);
    const active = page.locator('.presenter-slide.is-active');
    await expect(active.locator('.slide-canvas')).toHaveAttribute('data-layout', 'title');
    await expect(active.locator('.slide-master-page')).toHaveText(`1 / ${total}`);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.presenter-slide.is-active .slide-master-footer-text')).toHaveText('Ada · The open web');
  });
});
