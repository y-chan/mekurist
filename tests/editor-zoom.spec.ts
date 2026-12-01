import { expect, type Page } from '@playwright/test';
import { test } from './fixture';

type WheelZoomEventInit = Pick<WheelEventInit, 'clientX' | 'clientY' | 'deltaX' | 'deltaY' | 'deltaMode' | 'metaKey' | 'ctrlKey'>;

async function dispatchWheel(page: Page, selector: string, init: WheelZoomEventInit) {
  return page.locator(selector).evaluate((element, options) => {
    const bounds = element.getBoundingClientRect();
    return element.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: options.clientX ?? bounds.left + bounds.width / 2,
      clientY: options.clientY ?? bounds.top + bounds.height / 2,
      ...options,
    }));
  }, init);
}

async function dispatchGesture(page: Page, selector: string, type: string, scale?: number, point?: { clientX: number; clientY: number }) {
  return page.locator(selector).evaluate((element, input) => {
    const event = new Event(input.type, { bubbles: true, cancelable: true });
    if (input.scale !== undefined) Object.defineProperty(event, 'scale', { value: input.scale });
    const bounds = element.getBoundingClientRect();
    Object.defineProperty(event, 'clientX', { value: input.clientX ?? bounds.left + bounds.width / 2 });
    Object.defineProperty(event, 'clientY', { value: input.clientY ?? bounds.top + bounds.height / 2 });
    return element.dispatchEvent(event);
  }, { type, scale, ...point });
}

test('zooms the slide with modified wheel and WebKit pinch input only', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const frame = page.locator('#slide-frame');
  await expect(page.locator('#slide-viewport .slide-canvas')).toBeVisible();
  await expect(frame).toBeVisible();
  const frameWidth = () => frame.evaluate((element) => element.getBoundingClientRect().width);
  const initialWidth = await frameWidth();
  const initialFrame = await frame.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x, y: bounds.y };
  });

  const unmodifiedWheelNotCanceled = await dispatchWheel(page, '#stage-area', { deltaX: -60, deltaY: -45 });
  expect(unmodifiedWheelNotCanceled).toBe(false);
  const pannedFrame = await frame.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x, y: bounds.y };
  });
  expect(pannedFrame.x).toBeGreaterThan(initialFrame.x);
  expect(pannedFrame.y).toBeGreaterThan(initialFrame.y);
  expect(await frameWidth()).toBe(initialWidth);

  await page.locator('#fit-canvas').click();

  const sidebarWheelNotCanceled = await dispatchWheel(page, '#slide-list', { deltaY: -120, metaKey: true });
  expect(sidebarWheelNotCanceled).toBe(true);
  expect(await frameWidth()).toBe(initialWidth);

  const bottomBarWheelNotCanceled = await dispatchWheel(page, '#zoom-level', { deltaY: -120, ctrlKey: true });
  expect(bottomBarWheelNotCanceled).toBe(true);
  expect(await frameWidth()).toBe(initialWidth);

  const ctrlWheelNotCanceled = await dispatchWheel(page, '#slide-frame', { deltaY: -80, ctrlKey: true });
  expect(ctrlWheelNotCanceled).toBe(false);
  const ctrlWidth = await frameWidth();
  expect(ctrlWidth).toBeGreaterThan(initialWidth);

  const metaWheelNotCanceled = await dispatchWheel(page, '#slide-frame', { deltaY: -80, metaKey: true });
  expect(metaWheelNotCanceled).toBe(false);
  const metaWidth = await frameWidth();
  expect(metaWidth).toBeGreaterThan(ctrlWidth);
  await expect(page.locator('#zoom-level')).toHaveText(/^\d+%$/);

  const zoomOutNotCanceled = await dispatchWheel(page, '#slide-frame', { deltaY: 40, ctrlKey: true });
  expect(zoomOutNotCanceled).toBe(false);
  const zoomOutWidth = await frameWidth();
  expect(zoomOutWidth).toBeLessThan(metaWidth);

  const stageBox = (await page.locator('#stage-area').boundingBox())!;
  const marginPoint = { clientX: stageBox.x + 10, clientY: stageBox.y + stageBox.height / 2 };
  const gestureStartedNotCanceled = await dispatchGesture(page, '#stage-area', 'gesturestart', undefined, marginPoint);
  expect(gestureStartedNotCanceled).toBe(false);
  const gestureChangedNotCanceled = await dispatchGesture(page, '#stage-area', 'gesturechange', 1.25, marginPoint);
  expect(gestureChangedNotCanceled).toBe(false);
  const gestureWidth = await frameWidth();
  expect(gestureWidth).toBeGreaterThan(zoomOutWidth);

  const duplicateWheelNotCanceled = await dispatchWheel(page, '#slide-frame', { deltaY: -80, ctrlKey: true });
  expect(duplicateWheelNotCanceled).toBe(false);
  expect(await frameWidth()).toBe(gestureWidth);

  await dispatchGesture(page, '#stage-area', 'gestureend', undefined, marginPoint);
  await dispatchWheel(page, '#slide-frame', { deltaY: -40, ctrlKey: true });
  expect(await frameWidth()).toBeGreaterThan(gestureWidth);
});

test('keeps the canvas point under the pointer fixed while zooming', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const frame = page.locator('#slide-frame');
  await expect(page.locator('#slide-viewport .slide-canvas')).toBeVisible();
  const before = (await frame.boundingBox())!;
  const pointInSlide = { x: 0.3, y: 0.65 };
  const anchor = {
    clientX: before.x + before.width * pointInSlide.x,
    clientY: before.y + before.height * pointInSlide.y,
  };

  const canceled = await dispatchWheel(page, '#slide-frame', { deltaY: -100, ctrlKey: true, ...anchor });
  expect(canceled).toBe(false);
  const after = (await frame.boundingBox())!;
  expect(Math.abs(after.x + after.width * pointInSlide.x - anchor.clientX)).toBeLessThan(2);
  expect(Math.abs(after.y + after.height * pointInSlide.y - anchor.clientY)).toBeLessThan(2);
});

test('zooms from the gray pasteboard around the pointer', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#stage-area');
  const frame = page.locator('#slide-frame');
  await expect(page.locator('#slide-viewport .slide-canvas')).toBeVisible();
  const stageBox = (await stage.boundingBox())!;
  const before = (await frame.boundingBox())!;
  const anchor = { clientX: stageBox.x + 10, clientY: stageBox.y + stageBox.height / 2 };
  expect(anchor.clientX).toBeLessThan(before.x);

  const pointInSlide = {
    x: (anchor.clientX - before.x) / before.width,
    y: (anchor.clientY - before.y) / before.height,
  };
  const canceled = await dispatchWheel(page, '#stage-area', { deltaY: -100, ctrlKey: true, ...anchor });
  expect(canceled).toBe(false);

  const after = (await frame.boundingBox())!;
  expect(after.width).toBeGreaterThan(before.width);
  expect(Math.abs(after.x + after.width * pointInSlide.x - anchor.clientX)).toBeLessThan(2);
  expect(Math.abs(after.y + after.height * pointInSlide.y - anchor.clientY)).toBeLessThan(2);
});

test('keeps physical modifier wheel gain and boosts synthetic pinch wheel gain', async ({ page, workspace }) => {
  await page.goto(workspace.editorUrl);
  const frame = page.locator('#slide-frame');
  const fit = page.locator('#fit-canvas');
  await expect(frame).toBeVisible();
  const widthAfterWheel = async (options: WheelZoomEventInit) => {
    const canceled = await dispatchWheel(page, '#slide-frame', { deltaY: -50, ...options });
    expect(canceled).toBe(false);
    return (await frame.boundingBox())!.width;
  };

  await fit.click();
  const initialWidth = (await frame.boundingBox())!.width;
  const syntheticControlWidth = await widthAfterWheel({ ctrlKey: true });

  await fit.click();
  await page.keyboard.down('Control');
  const physicalControlWidth = await widthAfterWheel({ ctrlKey: true });
  await page.keyboard.up('Control');

  await fit.click();
  await page.keyboard.down('Meta');
  const commandWidth = await widthAfterWheel({ metaKey: true });
  await page.keyboard.up('Meta');

  const syntheticControlGain = syntheticControlWidth / initialWidth;
  const physicalControlGain = physicalControlWidth / initialWidth;
  const commandGain = commandWidth / initialWidth;
  expect(syntheticControlGain).toBeGreaterThan(physicalControlGain + 0.03);
  expect(Math.abs(physicalControlGain - commandGain)).toBeLessThan(0.01);
});
