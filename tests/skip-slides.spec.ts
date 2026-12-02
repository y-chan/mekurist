import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('skips a slide in the presentation but keeps it in the editor', async ({ page, workspace }) => {
  const manifestPath = path.join(workspace.root, 'presentation.json');
  const manifest = async () => JSON.parse(await readFile(manifestPath, 'utf8'));
  const skipOf = async (id: string) => (await manifest()).slides.find((slide: { id: string }) => slide.id === id)?.skip;
  const initial = await manifest();
  initial.master = { pageNumber: '{page} / {total}' };
  await writeFile(manifestPath, `${JSON.stringify(initial, null, 2)}\n`);
  const ids: string[] = initial.slides.map((slide: { id: string }) => slide.id);
  const presented = ids.filter((id) => id !== 'turn-the-page');

  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const canvas = stage.locator('.slide-canvas');
  const menu = page.getByRole('menu');
  const card = (id: string) => page.locator(`#slide-list button[data-slide-id="${id}"]`);
  await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
  await expect(card('workflow').locator('.slide-master-page')).toHaveText(`3 / ${ids.length}`);

  await card('turn-the-page').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Skip slide' }).click();
  await expect.poll(() => skipOf('turn-the-page')).toBe(true);
  await expect(card('turn-the-page')).toHaveClass(/is-skipped/);
  await expect(card('turn-the-page').locator('.slide-thumbnail')).toHaveCSS('opacity', '0.4');
  await expect(page.getByRole('option', { name: /Turn the page.*Skipped/ })).toBeVisible();
  await expect(page.locator('#slide-skip')).toHaveAttribute('aria-pressed', 'true');

  // The editor still shows the skipped slide, without a page number; later slides renumber.
  await expect(canvas).toHaveAttribute('data-slide-id', 'turn-the-page');
  await expect(canvas.locator('[data-object-id="headline"]')).toBeVisible();
  await expect(canvas.locator('.slide-master-page')).toHaveCount(0);
  await expect(card('workflow').locator('.slide-master-page')).toHaveText(`2 / ${presented.length}`);

  // Present from a skipped slide starts at the next presented slide.
  await expect(page.locator('#present-link')).toHaveAttribute('href', /#workflow$/);

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => skipOf('turn-the-page')).toBeUndefined();
  await expect(card('turn-the-page')).not.toHaveClass(/is-skipped/);
  await expect(card('turn-the-page').locator('.slide-skip-badge')).toHaveCount(0);
  await expect(card('workflow').locator('.slide-master-page')).toHaveText(`3 / ${ids.length}`);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(() => skipOf('turn-the-page')).toBe(true);
  await expect(card('turn-the-page')).toHaveClass(/is-skipped/);

  // The context menu and the Inspector toggle it back.
  await card('turn-the-page').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Show slide' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#slide-skip').click();
  await expect.poll(() => skipOf('turn-the-page')).toBeUndefined();
  await expect(page.locator('#slide-skip')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#slide-skip').click();
  await expect.poll(() => skipOf('turn-the-page')).toBe(true);

  await workspace.buildAndServe(async (siteUrl) => {
    const presentUrl = new URL('present/', siteUrl).href;
    const html = await (await page.request.get(presentUrl)).text();
    expect(html).toContain('data-slide-id="workflow"');
    expect(html).not.toContain('data-slide-id="turn-the-page"');
    expect(html).not.toContain('Turn page.');
    expect(html).not.toContain('Stable IDs link objects across slides.');

    await page.goto(presentUrl);
    const active = page.locator('.presenter-slide.is-active');
    const counter = page.locator('[data-slide-counter]');
    await expect(page.locator('.presenter-slide')).toHaveCount(presented.length);
    await expect(active).toHaveAttribute('data-slide-id', 'introduction');
    await expect(counter).toHaveText(new RegExp(`^1 / ${presented.length}`));
    await expect(active.locator('.slide-master-page')).toHaveText(`1 / ${presented.length}`);

    await page.keyboard.press('ArrowRight');
    await expect(active).toHaveAttribute('data-slide-id', 'workflow');
    await expect(counter).toHaveText(new RegExp(`^2 / ${presented.length}`));
    await expect(active.locator('.slide-master-page')).toHaveText(`2 / ${presented.length}`);
    await page.keyboard.press('ArrowLeft');
    await expect(active).toHaveAttribute('data-slide-id', 'introduction');
    await page.keyboard.press('End');
    await expect(active).toHaveAttribute('data-slide-id', presented.at(-1)!);
    await expect(counter).toHaveText(new RegExp(`^${presented.length} / ${presented.length}`));
    await page.keyboard.press('Home');
    await expect(active).toHaveAttribute('data-slide-id', 'introduction');

    // A link to a skipped slide opens the first slide.
    await page.goto('about:blank');
    await page.goto(`${presentUrl}#turn-the-page`);
    await expect(active).toHaveAttribute('data-slide-id', 'introduction');
    await expect(counter).toHaveText(new RegExp(`^1 / ${presented.length}`));
  });
});
