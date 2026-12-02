import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixture';
import type { Project, SlideLayout } from '../packages/core/project';

async function drag(page: Page, locator: Locator, dx: number, dy: number, beforeRelease?: () => Promise<void>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('The selected item has no visible bounds.');
  const fromX = box.x + box.width / 2;
  const fromY = box.y + box.height / 2;
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX + dx, fromY + dy, { steps: 6 });
  await beforeRelease?.();
  await page.mouse.up();
}

async function readLayout(file: string): Promise<SlideLayout> {
  return JSON.parse(await readFile(file, 'utf8')) as SlideLayout;
}

test('exports the same canvas after visual edits, external changes and duplication', async ({ page, workspace }, info) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const original = await readLayout(layoutPath);
  const originalSource = await readFile(sourcePath, 'utf8');
  // The working deck can be edited. Start the isolated test with the resize handle inside the canvas.
  original.objects.paper.position = { x: 757, y: 44 };
  original.objects.paper.size = { width: 477, height: 632 };
  await writeFile(layoutPath, JSON.stringify(original, null, 2));

  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const photo = stage.locator('[data-object-id="paper"]');
  const resizeHandle = page.locator('[data-editor-resize-handle]');

  await expect(photo).toBeVisible();
  await expect(photo).toHaveJSProperty('complete', true);
  await expect.poll(() => photo.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('editor.png') });
  await drag(page, photo, -46, 16);
  await expect(resizeHandle).toBeVisible();
  await drag(page, resizeHandle, -24, -28);
  await expect(page.locator('#save-label')).toHaveText('Saved');
  const edited = await readLayout(layoutPath);
  expect(edited.objects.paper.position!.x).toBeLessThan(original.objects.paper.position!.x);
  expect(edited.objects.paper.size!.width).toBeLessThan(original.objects.paper.size!.width);
  expect(await readFile(sourcePath, 'utf8')).toBe(originalSource);

  await page.reload();
  await expect(photo).toHaveCSS('left', `${edited.objects.paper.position!.x}px`);
  await expect(photo).toHaveCSS('width', `${edited.objects.paper.size!.width}px`);

  const stylesheet = path.join(workspace.root, 'src/styles/editor.css');
  await page.evaluate(() => { document.documentElement.dataset.hmrProbe = 'session'; });
  await writeFile(stylesheet, `${await readFile(stylesheet, 'utf8')}\n:root { --mekurist-test-hmr: ready; }\n`);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement)
    .getPropertyValue('--mekurist-test-hmr').trim())).toBe('ready');
  await expect(page.locator('html')).toHaveAttribute('data-hmr-probe', 'session');

  const updatedSource = originalSource.replace('THE OPEN WEB', 'EDITED FROM DISK');
  await writeFile(sourcePath, updatedSource);
  await expect(stage.getByText('EDITED FROM DISK')).toBeVisible();
  const external = structuredClone(edited);
  external.objects.paper.position!.x = 690;
  await drag(page, photo, 18, 10, () => writeFile(layoutPath, JSON.stringify(external, null, 2)));
  const reloadExternal = page.locator('#reload-external');
  await expect(reloadExternal).toBeVisible();
  expect((await readLayout(layoutPath)).objects.paper.position!.x).toBe(690);
  await reloadExternal.click();
  await expect(photo).toHaveCSS('left', '690px');

  const duplication = page.waitForResponse((response) =>
    response.url().endsWith('/api/duplicate') && response.request().method() === 'POST');
  await page.getByRole('tab', { name: 'Slide', exact: true }).click();
  await page.getByRole('toolbar', { name: 'Slide commands' }).getByRole('button', { name: 'Duplicate slide' }).click();
  const duplicationResponse = await duplication;
  await page.getByRole('tab', { name: 'Edit', exact: true }).click();
  expect(duplicationResponse.ok(), await duplicationResponse.text()).toBe(true);
  const { id: duplicate, project } = await duplicationResponse.json() as { id: string; project: Project };
  expect(duplicate).not.toBe('introduction');
  expect(project.slides[1].id).toBe(duplicate);
  expect(project.slides[1].layout.objects.paper).toBeDefined();
  expect(project.slides[1].source).toBe(updatedSource);

  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', duplicate);
  await expect(photo).toHaveCSS('left', '690px');
  await drag(page, photo, -51, -12);
  await expect(page.locator('#save-label')).toHaveText('Saved');
  const duplicateLayout = await readLayout(path.join(workspace.root, `slides/${duplicate}.layout.json`));
  expect(duplicateLayout.objects.paper.position!.x).toBeLessThan(690);
  expect((await readLayout(layoutPath)).objects.paper.position!.x).toBe(690);

  const liveSlide = await page.request.get(new URL(`api/render?id=${duplicate}`, workspace.editorUrl).href);
  expect(liveSlide.ok()).toBe(true);
  const expectedCanvas = await page.evaluate((html) =>
    new DOMParser().parseFromString(html, 'text/html').querySelector('.slide-canvas')?.outerHTML,
  await liveSlide.text());
  expect(expectedCanvas).toBeTruthy();

  await workspace.buildAndServe(async (siteUrl) => {
    await page.addInitScript(() => {
      const nativeTransition = document.startViewTransition?.bind(document);
      if (!nativeTransition) return;
      document.startViewTransition = (update) => {
        const transition = nativeTransition(update);
        void transition.ready.then(() => {
          document.documentElement.dataset.testTransition = 'ready';
        }, () => {
          document.documentElement.dataset.testTransition = 'skipped';
        });
        return transition;
      };
    });
    await page.goto(new URL('present/#introduction', siteUrl).href);
    const activeSlide = page.locator('.presenter-slide.is-active');
    await expect(activeSlide).toHaveAttribute('data-slide-id', 'introduction');
    await page.keyboard.press('ArrowRight');
    await expect(activeSlide).toHaveAttribute('data-slide-id', duplicate);
    await expect(page.locator('html')).toHaveAttribute('data-test-transition', 'ready');
    // Magic Move wraps shared text in spans while it plays and removes them when it ends.
    await expect.poll(() => activeSlide.locator('.slide-canvas').evaluate((canvas) => canvas.outerHTML)).toBe(expectedCanvas);
    await expect.poll(() => activeSlide.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath('presenter.png'), animations: 'disabled' });

    await page.goto(new URL('present/#workflow', siteUrl).href);
    await expect(activeSlide.getByRole('table')).toBeVisible();
    expect((await page.request.get(new URL('api/project', siteUrl).href)).status()).toBe(404);
    expect((await page.request.get(new URL('api/layout', siteUrl).href)).status()).toBe(404);
  });
});
