import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

// A 2 × 1 PNG.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwHwyBDAA9/wX7cRkJvQAAAABJRU5ErkJggg==', 'base64');

test('inserts, copies and deletes text, shapes and images from the toolbar', async ({ page, workspace }) => {
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const originalSource = await readFile(sourcePath, 'utf8');
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  const toolbar = page.getByRole('toolbar', { name: 'Insert' });

  await toolbar.getByRole('button', { name: 'Text' }).click();
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  await expect(field).toBeFocused();
  await page.keyboard.type('Inserted words');
  await field.press('Enter');
  await expect(stage.locator('[data-object-id="text"]')).toHaveText('Inserted words');
  await expect.poll(() => readFile(sourcePath, 'utf8')).toBe(`${originalSource}\n<Text id="text">Inserted words</Text>\n`);
  const layout = JSON.parse(await readFile(layoutPath, 'utf8'));
  expect(layout.objects.text).toMatchObject({ position: expect.any(Object), size: expect.any(Object), style: { fontSize: 40 } });

  await page.keyboard.press('ControlOrMeta+c');
  await expect(page.locator('#toast')).toHaveText('Copied');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(stage.locator('[data-object-id="text-2"]')).toHaveText('Inserted words');
  expect(await readFile(sourcePath, 'utf8')).toContain('<Text id="text-2">Inserted words</Text>');
  const copiedLayout = JSON.parse(await readFile(layoutPath, 'utf8')).objects;
  expect(copiedLayout['text-2'].position.x).toBe(copiedLayout.text.position.x + 20);

  await toolbar.getByRole('button', { name: 'Ellipse' }).click();
  const ellipse = stage.locator('[data-object-id="shape"]');
  await expect(ellipse).toBeVisible();
  await expect(ellipse).toHaveCSS('border-radius', '50%');
  await expect(page.locator('#object-id')).toHaveText('shape');
  await page.keyboard.press('Delete');
  await expect(ellipse).toHaveCount(0);
  expect(await readFile(sourcePath, 'utf8')).not.toContain('id="shape"');
  expect(JSON.parse(await readFile(layoutPath, 'utf8')).objects.shape).toBeUndefined();

  await page.locator('#image-input').setInputFiles({ name: 'tiny dot.png', mimeType: 'image/png', buffer: png });
  const image = stage.locator('[data-object-id="image"]');
  await expect(image).toBeVisible();
  expect(await readdir(path.join(workspace.root, 'public/assets/images'))).toContain('tiny-dot.png');
  expect(await readFile(sourcePath, 'utf8')).toContain('<Image id="image" src="../assets/images/tiny-dot.png" alt="tiny dot" />');
  const imageLayout = JSON.parse(await readFile(layoutPath, 'utf8')).objects.image;
  expect(imageLayout.size.width / imageLayout.size.height).toBe(2);

  // The 2 × 1 test image is too small to click on the canvas.
  await page.locator('#objects-tab').click();
  await page.locator('#object-list [data-list-object-id="image"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete', exact: false }).first().click();
  await expect(image).toHaveCount(0);
  await page.locator('#slides-tab').click();

  // A Markdown slide becomes MDX when it receives its first object.
  await page.locator('#slide-list button[data-slide-id="workflow"]').click();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'workflow');
  await toolbar.getByRole('button', { name: 'Rectangle' }).click();
  await expect(stage.locator('[data-object-id="shape"]')).toBeVisible();
  expect(await readFile(path.join(workspace.root, 'slides/workflow.mdx'), 'utf8')).toMatch(/<Shape id="shape" \/>\n$/);
  await expect(readFile(path.join(workspace.root, 'slides/workflow.md'))).rejects.toThrow();
  await stage.getByRole('heading').first().dblclick();
  const heading = stage.getByRole('textbox', { name: 'Text', exact: true });
  await heading.fill('Still editable');
  await heading.press('Enter');
  await expect(stage.getByRole('heading', { name: 'Still editable' })).toBeVisible();
});
