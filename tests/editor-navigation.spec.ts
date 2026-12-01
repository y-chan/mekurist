import { expect } from '@playwright/test';
import { test } from './fixture';

test('moves between slides with Up and Down and keeps list focus on the selected slide', async ({ page, workspace }) => {
	await page.goto(workspace.editorUrl);
	const slides = page.locator('#slide-list [role="option"]');
	const canvas = page.locator('#slide-viewport .slide-canvas');
	const slideId = async (index: number) => slides.nth(index).getAttribute('data-slide-id');
	const firstId = await slideId(0);
	const lastIndex = await slides.count() - 1;
	const lastId = await slideId(lastIndex);

	await expect(canvas).toHaveAttribute('data-slide-id', firstId!);
	await page.keyboard.press('ArrowUp');
	await expect(canvas).toHaveAttribute('data-slide-id', firstId!);
	await page.keyboard.press('ArrowDown');
	await expect(canvas).toHaveAttribute('data-slide-id', await slideId(1) as string);
	await page.keyboard.press('ArrowUp');
	await expect(canvas).toHaveAttribute('data-slide-id', firstId!);
	await expect(slides.nth(0)).not.toBeFocused();

	for (let index = 0; index < lastIndex; index += 1) await page.keyboard.press('ArrowDown');
	await expect(canvas).toHaveAttribute('data-slide-id', lastId!);
	await page.keyboard.press('ArrowDown');
	await expect(canvas).toHaveAttribute('data-slide-id', lastId!);

	await slides.last().press('ArrowUp');
	await expect(canvas).toHaveAttribute('data-slide-id', await slideId(lastIndex - 1) as string);
	await expect(slides.nth(lastIndex - 1)).toBeFocused();
	await expect(slides.nth(lastIndex - 1)).toHaveAttribute('aria-selected', 'true');
	await expect(slides.nth(lastIndex - 1)).toHaveAttribute('tabindex', '0');
	await slides.nth(lastIndex - 1).press('ArrowDown');
	await expect(canvas).toHaveAttribute('data-slide-id', lastId!);
	await expect(slides.last()).toBeFocused();
});

test('keeps Up and Down nudges on a focused canvas object and ignores them while editing text', async ({ page, workspace }) => {
	await page.goto(workspace.editorUrl);
	const canvas = page.locator('#slide-viewport .slide-canvas');
	const heading = page.locator('#slide-viewport [data-object-id="headline"]');
	await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
	await heading.click();
	await expect(heading).toBeFocused();
	const topBefore = Number.parseFloat(await heading.evaluate((element) => getComputedStyle(element).top));
	await page.keyboard.press('ArrowDown');
	await expect.poll(async () => Number.parseFloat(await heading.evaluate((element) => getComputedStyle(element).top))).toBe(topBefore + 1);
	await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');

	await page.keyboard.press('Escape');
	await page.keyboard.press('ArrowDown');
	await expect(canvas).toHaveAttribute('data-slide-id', 'turn-the-page');

	await page.keyboard.press('ArrowUp');
	await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
	await heading.dblclick();
	const textField = page.locator('#slide-viewport [aria-label="Text"]');
	await expect(textField).toBeFocused();
	await textField.press('ArrowDown');
	await expect(canvas).toHaveAttribute('data-slide-id', 'introduction');
	await expect(textField).toBeFocused();
});
