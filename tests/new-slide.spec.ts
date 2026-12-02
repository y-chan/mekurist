import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('adds and edits a new slide, then presents its LaTeX from a static build', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const slides = page.locator('#slide-list button');
  const canvas = stage.locator('.slide-canvas');
  await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
  const previousCount = await slides.count();
  await page.getByRole('button', { name: 'Add slide', exact: true }).click();
  const heading = stage.getByRole('heading', { name: 'Untitled slide' });
  await expect(heading).toBeVisible();
  await expect(slides).toHaveCount(previousCount + 1);
  const id = (await canvas.getAttribute('data-slide-id'))!;
  await expect(slides.nth(1)).toHaveAttribute('data-slide-id', id);
  const sourcePath = path.join(workspace.root, 'slides', `${id}.mdx`);
  expect(await readFile(sourcePath, 'utf8')).toBe('# Untitled slide\n');

  await heading.dblclick();
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  await field.fill('Equation $E = mc^2$');
  await field.press('Enter');
  const inline = stage.locator('h1 .katex');
  await expect(inline).toHaveCSS('font-family', /KaTeX_Main/);
  const source = await readFile(sourcePath, 'utf8');
  expect(source).toBe('# Equation $E = mc^2$\n');
  await writeFile(sourcePath, source + String.raw`
$$
\frac{1}{2}
$$
`);
  await expect(stage.locator('.katex-display math')).toHaveCount(1);

  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL(`present/#${id}`, siteUrl).href);
    const active = page.locator('.presenter-slide.is-active');
    await expect(active).toHaveAttribute('data-slide-id', id);
    await expect(active.locator('h1 .katex')).toHaveCSS('font-family', /KaTeX_Main/);
    await expect(active.locator('.katex-display mfrac')).toHaveCount(1);
    const fonts = await page.evaluate(async () => (await document.fonts.load('16px KaTeX_Main')).length);
    expect(fonts).toBeGreaterThan(0);
  });
});
