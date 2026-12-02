import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('adds, edits, converts and undoes a Markdown list', async ({ page, workspace }) => {
  const sourcePath = path.join(workspace.root, 'slides/workflow.md');
  const original = await readFile(sourcePath, 'utf8');
  const source = () => readFile(sourcePath, 'utf8');
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  const listButtons = page.locator('#list-fields');

  // MDX Text holds inline text only, so the List buttons explain why they are off.
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'introduction');
  await stage.locator('[data-object-id="headline"]').click();
  await expect(listButtons).toBeVisible();
  await expect(listButtons.getByRole('button', { name: 'Numbered list' })).toBeDisabled();
  await expect(listButtons.getByRole('button', { name: 'Numbered list' })).toHaveAttribute('title', /inline text only/);

  await page.locator('#slide-list button[data-slide-id="workflow"]').click();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'workflow');
  await page.getByRole('toolbar', { name: 'Insert' }).getByRole('button', { name: 'Bulleted list' }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('- Item');
  await expect.poll(source).toBe(`${original}\n- Item\n`);
  // The Markdown slide stays Markdown.
  await expect(readFile(path.join(workspace.root, 'slides/workflow.mdx'))).rejects.toThrow();

  // Typing replaces the selected item text; Enter adds items, Tab and an empty item's Enter change the level.
  await page.keyboard.type('First');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second **bold**');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('- First\n  - Second **bold**\n  - ');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Third');
  await expect(field).toHaveValue('- First\n  - Second **bold**\n- Third');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(field).toHaveCount(0);
  const edited = `${original}\n- First\n  - Second **bold**\n- Third\n`;
  expect(await source()).toBe(edited);
  const list = stage.locator('ul[data-text-kind="list"]');
  await expect(list.locator(':scope > li')).toHaveText([/^First\s*Second bold\s*$/, 'Third']);
  await expect(list.locator('ul > li strong')).toHaveText('bold');

  // The Inspector switches the list to numbered and keeps the nested line under its item.
  await list.click();
  await expect(page.locator('#object-kind')).toHaveText('LIST');
  await expect(listButtons.getByRole('button', { name: 'Bulleted list' })).toHaveAttribute('aria-pressed', 'true');
  await listButtons.getByRole('button', { name: 'Numbered list' }).click();
  const numbered = `${original}\n1. First\n   - Second **bold**\n2. Third\n`;
  await expect.poll(source).toBe(numbered);
  const ordered = stage.locator('ol[data-text-kind="list"]');
  await expect(ordered).toBeVisible();
  await expect(listButtons.getByRole('button', { name: 'Numbered list' })).toHaveAttribute('aria-pressed', 'true');

  // Each committed list edit is one undo step.
  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await undo.click();
  await expect.poll(source).toBe(edited);
  await undo.click();
  await expect.poll(source).toBe(`${original}\n- Item\n`);
  await redo.click();
  await expect.poll(source).toBe(edited);
  await redo.click();
  await expect.poll(source).toBe(numbered);
  await expect(ordered).toBeVisible();

  // Enter on an empty last item ends the list and saves it unchanged.
  await ordered.dblclick();
  await expect(field).toHaveValue('1. First\n   - Second **bold**\n2. Third');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('1. First\n   - Second **bold**\n2. Third\n3. ');
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  expect(await source()).toBe(numbered);

  // The context menu turns a paragraph into a list item.
  const paragraph = stage.getByText('A presentation is a folder');
  await paragraph.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Bulleted list' }).click();
  await expect.poll(source).toContain('\n- A presentation is a folder you can open');
  await expect(stage.locator('ul[data-text-kind="list"]').first()).toContainText('A presentation is a folder');

  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/#workflow', siteUrl).href);
    const slide = page.locator('.presenter-slide.is-active');
    await expect(slide).toHaveAttribute('data-slide-id', 'workflow');
    await expect(slide.locator('ol > li')).toHaveText([/^First\s*Second bold\s*$/, 'Third']);
    await expect(slide.locator('ol > li > ul > li')).toHaveText('Second bold');
  });
});
