import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('changes text and appearance styles from the Inspector and saves them to the layout', async ({ page, workspace }, info) => {
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const source = await readFile(sourcePath, 'utf8');
  const readLayout = async () => JSON.parse(await readFile(layoutPath, 'utf8')).objects;
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const headline = stage.locator('[data-object-id="headline"]');
  await headline.click();
  await expect(page.locator('#object-id')).toHaveText('headline');

  const size = page.getByLabel('Font size', { exact: true });
  await expect(size).toHaveValue('113');
  await size.fill('80');
  await expect(headline).toHaveCSS('font-size', '80px');
  await expect(page.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Bold' }).click();
  await expect(headline).toHaveCSS('font-weight', '400');
  await page.getByRole('button', { name: 'Italic' }).click();
  await page.getByRole('button', { name: 'Align center', exact: true }).click();
  await page.getByLabel('Text color', { exact: true }).fill('#cc3300');
  await page.getByLabel('Font family').selectOption({ label: 'Serif' });
  await expect(headline).toHaveCSS('color', 'rgb(204, 51, 0)');
  await expect.poll(async () => (await readLayout()).headline.style).toEqual({
    color: '#cc3300',
    fontFamily: "Georgia, 'Times New Roman', serif",
    fontSize: 80,
    fontStyle: 'italic',
    letterSpacing: '-0.035em',
    lineHeight: 0.94,
    textAlign: 'center',
  });
  expect(await readFile(sourcePath, 'utf8')).toBe(source);

  // Removing an override returns the object to its rendered style.
  await page.getByRole('button', { name: 'Italic' }).click();
  await expect(headline).toHaveCSS('font-style', 'normal');
  await expect.poll(async () => (await readLayout()).headline.style.fontStyle).toBeUndefined();

  await page.getByRole('toolbar', { name: 'Insert' }).getByRole('button', { name: 'Rectangle' }).click();
  const shape = stage.locator('[data-object-id="shape"]');
  await expect(shape).toBeVisible();
  await expect(page.locator('#text-style-fields')).toBeHidden();
  await page.getByLabel('Fill color').fill('#00aa55');
  await page.getByLabel('Corner radius').fill('24');
  await page.getByLabel('Opacity').fill('50');
  await page.getByRole('button', { name: 'Shadow' }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(shape).toHaveCSS('background-color', 'rgb(0, 170, 85)');
  await expect(shape).toHaveCSS('border-top-left-radius', '24px');
  await expect(shape).toHaveCSS('opacity', '0.5');
  await expect.poll(async () => (await readLayout()).shape).toMatchObject({
    style: { background: '#00aa55', borderRadius: 24, opacity: 0.5, boxShadow: expect.any(String) },
    zIndex: -1,
  });
  await page.getByRole('button', { name: 'Remove border' }).click();
  await expect(shape).toHaveCSS('border-top-style', 'none');

  await page.reload();
  await expect(stage.locator('[data-object-id="shape"]')).toHaveCSS('background-color', 'rgb(0, 170, 85)');
  await expect(headline).toHaveCSS('font-size', '80px');
  await headline.click();
  await info.attach('inspector', { body: await page.screenshot(), contentType: 'image/png' });
});
