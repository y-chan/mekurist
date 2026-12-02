import { describe, expect, it } from 'vitest';
import {
  coverScale,
  cropFromView,
  cropViewFrom,
  cropZoom,
  panCropView,
  storedCrop,
  toFrameAxes,
  uncroppedBox,
  zoomCropView,
} from '../src/editor/crop-geometry';

// The sample photo and its box on the sample slide.
const natural = { width: 820, height: 1230 };
const frame = { width: 477, height: 632 };

describe('crop geometry', () => {
  it('starts uncropped images covering the frame, centered', () => {
    const view = cropViewFrom(undefined, frame, natural);
    expect(view.scale).toBeCloseTo(477 / 820);
    expect(cropZoom(view, frame, natural)).toBeCloseTo(1);
    const crop = cropFromView(view, frame, natural);
    expect(crop.x).toBe(0);
    expect(crop.width).toBe(1);
    expect(crop.height).toBeCloseTo(632 / (1230 * 477 / 820), 4);
    expect(crop.y).toBeCloseTo((1 - crop.height) / 2, 4);
    // A frame with the image's aspect ratio shows the whole image: nothing to store.
    expect(storedCrop(cropViewFrom(undefined, { width: 410, height: 615 }, natural), { width: 410, height: 615 }, natural)).toBeUndefined();
  });

  it('zooms around the frame center and keeps the region inside the image', () => {
    const view = zoomCropView(cropViewFrom(undefined, frame, natural), 2, frame, natural);
    expect(cropFromView(view, frame, natural)).toMatchObject({ x: 0.25, width: 0.5 });
    // Panning past an edge stops at the edge.
    const left = panCropView(view, 10_000, 0, frame, natural);
    expect(cropFromView(left, frame, natural).x).toBe(0);
    const right = panCropView(view, -10_000, -10_000, frame, natural);
    const crop = cropFromView(right, frame, natural);
    expect(crop.x + crop.width).toBeCloseTo(1, 6);
    expect(crop.y + crop.height).toBeCloseTo(1, 6);
    // Zooming below 1 is the same as 1.
    expect(zoomCropView(view, 0.5, frame, natural).scale).toBeCloseTo(coverScale(frame, natural));
  });

  it('pans by frame pixels at the current scale', () => {
    const view = zoomCropView(cropViewFrom(undefined, frame, natural), 2, frame, natural);
    // Moving the image 95.4 px left shows 95.4 / (2 · 477) = 0.1 more of the image on the right.
    const moved = panCropView(view, -95.4, 0, frame, natural);
    expect(cropFromView(moved, frame, natural).x).toBeCloseTo(0.35, 4);
  });

  it('shows a saved crop again, undistorted, and rounds stored values', () => {
    const saved = { x: 0.3123, y: 0.2, width: 0.5, height: 0.4416 };
    const view = cropViewFrom(saved, frame, natural);
    expect(cropFromView(view, frame, natural)).toEqual(saved);
    // A crop stretched by a Shift-resize keeps its width and gets the frame's aspect ratio.
    const stretched = cropViewFrom({ x: 0.25, y: 0.25, width: 0.5, height: 0.25 }, frame, natural);
    const fixed = cropFromView(stretched, frame, natural);
    expect(fixed.width).toBe(0.5);
    expect(fixed.height).toBe(0.4416);
  });

  it('turns canvas movement into frame axes', () => {
    const turned = toFrameAxes(10, 0, 90);
    expect(turned.dx).toBeCloseTo(0);
    expect(turned.dy).toBeCloseTo(-10);
  });

  it('grows the box around the whole image when the crop is removed', () => {
    const crop = { x: 0.25, y: 0.1, width: 0.5, height: 0.4 };
    expect(uncroppedBox({ x: 100, y: 50, width: 400, height: 200, rotation: 0 }, crop))
      .toEqual({ x: -100, y: 0, width: 800, height: 500, rotation: 0 });
    // Rotated by 180°, the image extends the other way around the frame's center.
    const rotated = uncroppedBox({ x: 100, y: 50, width: 400, height: 200, rotation: 180 }, crop);
    expect(rotated).toMatchObject({ width: 800, height: 500, rotation: 180 });
    // The image center is 100 px below the frame center (300, 150), so 100 px above it once turned.
    expect(rotated.x + rotated.width / 2).toBeCloseTo(300);
    expect(rotated.y + rotated.height / 2).toBeCloseTo(50);
  });
});
