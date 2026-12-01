import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('Space-drag pans without moving the selected object and Fit restores the centered camera', async ({ page, workspace }) => {
	await page.goto(workspace.editorUrl);
	const stage = page.locator('#stage-area');
	const frame = page.locator('#slide-frame');
	const headline = page.locator('#slide-viewport [data-object-id="headline"]');
	await expect(headline).toBeVisible();
	await headline.click();
	await expect(page.locator('#object-id')).toHaveText('headline');

	const layoutPath = path.join(workspace.root, 'slides/introduction.layout.json');
	const layoutBefore = await readFile(layoutPath, 'utf8');
	const initial = (await frame.boundingBox())!;
	const stageBox = (await stage.boundingBox())!;

	// Dragging on the blank stage without Space must leave the camera in place.
	const blank = { x: stageBox.x + 12, y: stageBox.y + 12 };
	await page.mouse.move(blank.x, blank.y);
	await page.mouse.down();
	await page.mouse.move(blank.x + 45, blank.y + 28, { steps: 3 });
	await page.mouse.up();
	const afterPlainDrag = (await frame.boundingBox())!;
	expect(Math.abs(afterPlainDrag.x - initial.x)).toBeLessThan(1);
	expect(Math.abs(afterPlainDrag.y - initial.y)).toBeLessThan(1);

	await headline.click();
	await expect(page.locator('#object-id')).toHaveText('headline');
	await page.keyboard.down('Space');
	await expect(stage).toHaveClass(/is-pan-ready/);
	await page.mouse.move(blank.x + 100, blank.y + 100);
	await page.mouse.down();
	await page.mouse.move(blank.x + 180, blank.y + 145, { steps: 5 });
	await expect(stage).toHaveClass(/is-panning/);
	await page.mouse.up();
	await page.keyboard.up('Space');

	const panned = (await frame.boundingBox())!;
	expect(Math.abs(panned.x - initial.x)).toBeGreaterThan(20);
	expect(Math.abs(panned.y - initial.y)).toBeGreaterThan(20);
	expect(panned.width).toBeCloseTo(initial.width, 0);
	expect(panned.height).toBeCloseTo(initial.height, 0);
	await expect(page.locator('#object-id')).toHaveText('headline');
	expect(await readFile(layoutPath, 'utf8')).toBe(layoutBefore);

	await page.locator('#fit-canvas').click();
	const fitted = (await frame.boundingBox())!;
	expect(Math.abs(fitted.x - initial.x)).toBeLessThan(1);
	expect(Math.abs(fitted.y - initial.y)).toBeLessThan(1);
	expect(fitted.width).toBeCloseTo(initial.width, 0);
	expect(fitted.height).toBeCloseTo(initial.height, 0);
	await expect(page.locator('#object-id')).toHaveText('headline');
});

test('out-of-slide text can be brought into view, selected, and moved with the pointer', async ({ page, workspace }) => {
	await page.goto(workspace.editorUrl);
	const stage = page.locator('#stage-area');
	const frame = page.locator('#slide-frame');
	const credit = page.locator('#slide-viewport [data-object-id="credit"]');
	await expect(credit).toBeVisible();
	await credit.click();
	const positionX = page.getByRole('spinbutton', { name: 'X position' });
	await positionX.fill('1950');
	await expect(credit).toHaveCSS('left', '1950px');
	await expect(page.locator('#save-label')).toHaveText('Unsaved');
	await expect(page.locator('#save-label')).toHaveText('Saved');

	// This places the object past the slide edge; moving the camera exposes it inside the stage.
	const stageBox = (await stage.boundingBox())!;
	await stage.click({ position: { x: 8, y: 8 } });
	const start = { x: stageBox.x + stageBox.width - 20, y: stageBox.y + stageBox.height / 2 };
	const frameBefore = (await frame.boundingBox())!;
	await page.keyboard.down('Space');
	await page.mouse.move(start.x, start.y);
	await page.mouse.down();
	await page.mouse.move(start.x - 700, start.y, { steps: 10 });
	await page.mouse.up();
	await page.keyboard.up('Space');

	const frameAfter = (await frame.boundingBox())!;
	expect(frameAfter.x).toBeLessThan(frameBefore.x - 600);
	const objectBox = (await credit.boundingBox())!;
	expect(objectBox.x).toBeGreaterThanOrEqual(stageBox.x);
	expect(objectBox.y).toBeGreaterThanOrEqual(stageBox.y);
	expect(objectBox.x + objectBox.width).toBeLessThanOrEqual(stageBox.x + stageBox.width);
	expect(objectBox.y + objectBox.height).toBeLessThanOrEqual(stageBox.y + stageBox.height);

	const point = { x: objectBox.x + objectBox.width / 2, y: objectBox.y + objectBox.height / 2 };
	const hitObjectId = await page.evaluate(({ x, y }) => {
		const target = document.elementFromPoint(x, y);
		return target?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
	}, point);
	expect(hitObjectId).toBe('credit');
	await page.mouse.click(point.x, point.y);
	await expect(page.locator('#object-id')).toHaveText('credit');

	await page.mouse.move(point.x, point.y);
	await page.mouse.down();
	await page.mouse.move(point.x + 30, point.y, { steps: 4 });
	await page.mouse.up();
	await expect.poll(async () => Number(await credit.evaluate((element) => (element as HTMLElement).style.left.replace('px', '')))).toBeGreaterThan(1950);
	await expect(page.locator('#object-id')).toHaveText('credit');
});
