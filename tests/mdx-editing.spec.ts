import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('edits a Text body in place and rejects a stale draft', async ({ page, workspace }) => {
  const sourcePath = path.join(workspace.root, 'slides/introduction.mdx');
  const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
  const originalLayout = await readFile(layoutPath);
  const prefix = '---\r\ntitle: 局所編集\r\n---\r\n\r\n{/* 前のコメント */}\r\n<Text id="summary">';
  const suffix = '</Text>\r\n\r\n<Text id="credit">結果 {1 + 2}{/* keep */}<span className="custom"> 色</span></Text>\r\n\r\n<Text id="headline">**Bold** next *italic*</Text>\r\n\r\n{/* 後のコメント */}\r\n';
  const originalText = '変更前のテキスト';
  const firstLine = '値 < 3 & {確認}';
  const secondLine = '*そのまま*';
  const replacement = `${firstLine}\n${secondLine}`;
  await writeFile(sourcePath, prefix + originalText + suffix);

  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const summary = stage.locator('[data-object-id="summary"]');
  const credit = stage.locator('[data-object-id="credit"]');
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  const error = page.locator('#text-editor-error');

  await expect(summary).toHaveText(originalText);
  await summary.click();
  await expect(page.locator('#object-id')).toHaveText('summary');
  await expect(field).toHaveCount(0);
  const originalBox = await summary.boundingBox();
  await summary.dblclick();
  await expect(field).toHaveValue(originalText);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await field.boundingBox())?.x).toBeCloseTo(originalBox!.x, 0);
  expect((await field.boundingBox())?.y).toBeCloseTo(originalBox!.y, 0);
  await field.fill(firstLine);
  await field.press('Shift+Enter');
  await page.keyboard.insertText(secondLine);
  await expect(field).toHaveValue(replacement);
  expect(await readFile(sourcePath, 'utf8')).toBe(prefix + originalText + suffix);
  await field.click();
  await expect(field).toHaveValue(replacement);
  const editBox = (await field.boundingBox())!;
  await page.mouse.move(editBox.x + editBox.width / 2, editBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(editBox.x - 24, editBox.y + 10, { steps: 8 });
  await page.mouse.up();
  await expect(field).toBeFocused();
  expect(await field.evaluate((input: HTMLTextAreaElement) => input.selectionEnd - input.selectionStart)).toBeGreaterThan(0);
  expect(await readFile(sourcePath, 'utf8')).toBe(prefix + originalText + suffix);
  // A browser may dispatch the click to the common ancestor of the press and release targets.
  await field.dispatchEvent('pointerdown', { isPrimary: true, button: 0, clientX: editBox.x + 10, clientY: editBox.y + 10 });
  await stage.dispatchEvent('click', { button: 0, detail: 1, clientX: editBox.x - 24, clientY: editBox.y + 10 });
  await expect(field).toBeFocused();
  await credit.click();
  await expect(field).toHaveCount(0);
  await expect.poll(() => summary.innerText()).toBe(replacement);
  await expect(credit).toHaveText('結果 3 色');
  await expect(credit).toBeFocused();
  await expect(page.locator('#object-id')).toHaveText('credit');

  const saved = await readFile(sourcePath, 'utf8');
  expect(saved.startsWith(prefix)).toBe(true);
  expect(saved.endsWith(suffix)).toBe(true);
  expect(saved).toContain('<br />');
  expect(saved).not.toBe(prefix + originalText + suffix);
  expect(await readFile(layoutPath)).toEqual(originalLayout);

  await page.reload();
  await expect.poll(() => summary.innerText()).toBe(replacement);
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue(replacement);
  await field.fill('保存できなかった下書き');
  const externallyChanged = saved.replace('前のコメント', '外部からの変更');
  await writeFile(sourcePath, externallyChanged);
  await stage.click({ position: { x: 4, y: 4 } });
  await expect(error).toBeVisible();
  await expect(field).toHaveValue('保存できなかった下書き');
  await expect(field).toBeFocused();
  expect(await readFile(sourcePath, 'utf8')).toBe(externallyChanged);
  await field.press('Escape');
  await expect(field).toHaveCount(0);

  await credit.dblclick();
  const protectedItems = field.locator('[data-protected-mdx]');
  await expect(protectedItems).toHaveText(['Expression', 'Comment', 'span']);
  await field.evaluate((editor) => {
    const selected = document.createRange();
    selected.selectNode(editor.querySelector('[data-protected-mdx]')!);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(selected);
  });
  await field.press('Backspace');
  await expect(protectedItems).toHaveCount(3);
  await field.evaluate((editor) => document.getSelection()!.collapse(editor.firstChild, 0));
  await page.keyboard.insertText('再');
  await field.evaluate((editor) => document.getSelection()!.collapse(editor, editor.childNodes.length));
  await page.keyboard.insertText(' 完');
  await field.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(credit).toHaveText('再結果 3 色 完');
  expect(await readFile(sourcePath, 'utf8')).toContain('再結果 {1 + 2}{/* keep */}<span className="custom"> 色</span>');

  const headline = stage.locator('[data-object-id="headline"]');
  await headline.dblclick();
  await expect(field.locator('strong')).toHaveText('Bold');
  await expect(field.locator('em')).toHaveText('italic');
  const richBox = (await field.boundingBox())!;
  await page.mouse.move(richBox.x + richBox.width / 3, richBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(richBox.x - 20, richBox.y + 20, { steps: 8 });
  await page.mouse.up();
  await expect(field).toBeFocused();
  await field.evaluate((editor) => {
    const following = editor.querySelector('strong')!.nextSibling!;
    document.getSelection()!.collapse(following, 0);
  });
  await page.keyboard.insertText('追加');
  await expect(field.locator('strong')).toHaveText('Bold追加');
  await field.press('Shift+Enter');
  await page.keyboard.insertText('続き');
  await stage.click({ position: { x: 4, y: 4 } });
  await expect(field).toHaveCount(0);
  await expect(page.getByText('Nothing selected')).toBeVisible();
  await expect(headline).not.toBeFocused();
  await expect(headline.locator('strong')).toHaveText('Bold追加続き');
  await expect(headline.locator('strong br')).toHaveCount(1);
  await expect(headline.locator('em')).toHaveText('italic');
  expect(await readFile(layoutPath)).toEqual(originalLayout);

  await summary.dblclick();
  await expect(field).toHaveValue(replacement);
  await page.locator('#slide-list button[data-slide-id="workflow"]').click();
  await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', 'workflow');
  await expect(field).toHaveCount(0);

  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/#introduction', siteUrl).href);
    await expect.poll(() => page.locator('.presenter-slide.is-active [data-object-id="summary"]').innerText()).toBe(replacement);
    await expect(page.locator('.presenter-slide.is-active [data-object-id="headline"] strong br')).toHaveCount(1);
    await expect(page.locator('.presenter-slide.is-active [data-object-id="credit"]')).toHaveText('再結果 3 色 完');
    expect((await page.request.get(new URL('api/text', siteUrl).href)).status()).toBe(404);
  });
});
