/**
 * Geometry of crop editing. While cropping, the frame (the object's box) stays
 * where it is and the whole image is scaled and panned behind it, without
 * distortion. A view describes that state:
 *
 * - `scale`: canvas pixels per natural image pixel
 * - `centerX`, `centerY`: the image point under the frame's center, as
 *   fractions of the natural size
 *
 * The image always covers the frame, so the scale is at least the "cover"
 * scale and the region stays inside the image.
 */
import { CROP_DIGITS, isFullCrop, type ImageCrop } from '../../packages/sdk/crop';

export type Size = { width: number; height: number };
export interface CropView {
	scale: number;
	centerX: number;
	centerY: number;
}
export interface FrameBox {
	x: number;
	y: number;
	width: number;
	height: number;
	/** Clockwise, in degrees, around the box center. */
	rotation: number;
}

/** The largest zoom the editor offers, relative to the cover scale. */
export const MAX_CROP_ZOOM = 8;

const round = (value: number, digits: number) => {
	const factor = 10 ** digits;
	const rounded = Math.round(value * factor) / factor;
	return Object.is(rounded, -0) ? 0 : rounded;
};
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The smallest scale at which the image covers the frame. */
export function coverScale(frame: Size, natural: Size): number {
	return Math.max(frame.width / natural.width, frame.height / natural.height);
}

/** Keep the scale at or above the cover scale and the region inside the image. */
export function clampCropView(view: CropView, frame: Size, natural: Size): CropView {
	const scale = Math.max(view.scale, coverScale(frame, natural));
	const halfWidth = frame.width / (scale * natural.width) / 2;
	const halfHeight = frame.height / (scale * natural.height) / 2;
	return {
		scale,
		centerX: clamp(view.centerX, halfWidth, 1 - halfWidth),
		centerY: clamp(view.centerY, halfHeight, 1 - halfHeight),
	};
}

/**
 * The view that shows a saved crop. The horizontal scale of the crop is kept;
 * a crop whose aspect ratio differs from the frame's is shown undistorted.
 * Without a crop the image covers the frame, centered.
 */
export function cropViewFrom(crop: ImageCrop | undefined, frame: Size, natural: Size): CropView {
	const view = crop
		? { scale: frame.width / (crop.width * natural.width), centerX: crop.x + crop.width / 2, centerY: crop.y + crop.height / 2 }
		: { scale: 0, centerX: 0.5, centerY: 0.5 };
	return clampCropView(view, frame, natural);
}

/** The crop a view shows, rounded to the precision the editor writes. */
export function cropFromView(view: CropView, frame: Size, natural: Size): ImageCrop {
	const clamped = clampCropView(view, frame, natural);
	const width = Math.min(1, round(frame.width / (clamped.scale * natural.width), CROP_DIGITS));
	const height = Math.min(1, round(frame.height / (clamped.scale * natural.height), CROP_DIGITS));
	return {
		x: clamp(round(clamped.centerX - width / 2, CROP_DIGITS), 0, round(1 - width, CROP_DIGITS)),
		y: clamp(round(clamped.centerY - height / 2, CROP_DIGITS), 0, round(1 - height, CROP_DIGITS)),
		width,
		height,
	};
}

/** The crop to store for a view, or undefined when the view shows the whole image. */
export function storedCrop(view: CropView, frame: Size, natural: Size): ImageCrop | undefined {
	const crop = cropFromView(view, frame, natural);
	return isFullCrop(crop) ? undefined : crop;
}

/** Zoom relative to the cover scale; 1 shows as much of the image as fits. */
export function cropZoom(view: CropView, frame: Size, natural: Size): number {
	return view.scale / coverScale(frame, natural);
}

/** Set the zoom, keeping the image point under the frame center. */
export function zoomCropView(view: CropView, zoom: number, frame: Size, natural: Size): CropView {
	return clampCropView({ ...view, scale: coverScale(frame, natural) * Math.max(1, zoom) }, frame, natural);
}

/** Move the image by a distance in frame pixels (along the frame's own axes). */
export function panCropView(view: CropView, dx: number, dy: number, frame: Size, natural: Size): CropView {
	return clampCropView({
		...view,
		centerX: view.centerX - dx / (view.scale * natural.width),
		centerY: view.centerY - dy / (view.scale * natural.height),
	}, frame, natural);
}

/** Turn a canvas distance into one along the axes of a box rotated by `rotation` degrees. */
export function toFrameAxes(dx: number, dy: number, rotation: number): { dx: number; dy: number } {
	const angle = (-rotation * Math.PI) / 180;
	return { dx: dx * Math.cos(angle) - dy * Math.sin(angle), dy: dx * Math.sin(angle) + dy * Math.cos(angle) };
}

/**
 * The box of the whole image when a crop is removed, keeping the image where
 * it is on the slide: the frame grows to the image's displayed size. Sizes and
 * coordinates are rounded to whole pixels.
 */
export function uncroppedBox(box: FrameBox, crop: ImageCrop): FrameBox {
	const width = box.width / crop.width;
	const height = box.height / crop.height;
	// The image's center relative to the frame's center, before rotation.
	const localX = -crop.x * width + width / 2 - box.width / 2;
	const localY = -crop.y * height + height / 2 - box.height / 2;
	const angle = (box.rotation * Math.PI) / 180;
	const centerX = box.x + box.width / 2 + localX * Math.cos(angle) - localY * Math.sin(angle);
	const centerY = box.y + box.height / 2 + localX * Math.sin(angle) + localY * Math.cos(angle);
	const roundedWidth = Math.max(1, Math.round(width));
	const roundedHeight = Math.max(1, Math.round(height));
	return {
		x: Math.round(centerX - roundedWidth / 2),
		y: Math.round(centerY - roundedHeight / 2),
		width: roundedWidth,
		height: roundedHeight,
		rotation: box.rotation,
	};
}
